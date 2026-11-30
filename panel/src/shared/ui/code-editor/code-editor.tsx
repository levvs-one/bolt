import type { editor } from 'monaco-editor'

import { Box, Text, useComputedColorScheme } from '@mantine/core'
import { notifications } from '@mantine/notifications'
import Editor, { EditorProps, OnMount } from '@monaco-editor/react'
import clsx from 'clsx'
import i18n, { t } from 'i18next'
import { parse } from 'jsonc-parser'
import { Fragment, ReactNode, useRef, useState } from 'react'

import {
    BASE_MONACO_OPTIONS,
    MONACO_LIGHT_THEME_NAME,
    MONACO_THEME_NAME
} from '@shared/constants/monaco-theme'
import { describeJsonPath } from '@shared/utils/monaco/json-path'
import { RepairResult, repairJsonInEditor } from '@shared/utils/monaco/repair-json'

import { LoaderModalShared } from '../loader-modal/loader-model.shared'
import styles from './CodeEditor.module.css'

const REPAIR_ACTION_ID = 'remnawave.repairJson'

// Текст — функцией: перевод на момент показа, после загрузки и смены языка.
const RESULT_COLORS: Record<RepairResult, { color: string; message: () => string }> = {
    failed: { color: 'red', message: () => t('bolt.text.json-repair-failed') },
    repaired: { color: 'teal', message: () => t('bolt.text.json-repaired') },
    unchanged: { color: 'gray', message: () => t('bolt.text.json-nothing') }
}

interface Props extends Omit<EditorProps, 'wrapperProps'> {
    footer?: ReactNode
    withJsonPath?: boolean
    wrapperProps?: Record<string, unknown> & { className?: string }
}

export function CodeEditor(props: Props) {
    const {
        defaultLanguage,
        footer,
        language,
        onMount,
        options,
        withJsonPath,
        wrapperProps,
        ...rest
    } = props

    const colorScheme = useComputedColorScheme('dark')
    const [jsonPath, setJsonPath] = useState<string[]>([])
    const documentTextRef = useRef('')
    const documentValueRef = useRef<unknown>(undefined)

    const isJson = (language ?? defaultLanguage) === 'json'
    const showJsonPath = withJsonPath ?? isJson

    const syncDocumentSnapshot = (instance: editor.IStandaloneCodeEditor) => {
        const model = instance.getModel()

        if (!model) return

        const text = model.getValue()

        documentTextRef.current = text
        documentValueRef.current = parse(text)
    }

    const updateJsonPath = (instance: editor.IStandaloneCodeEditor) => {
        const model = instance.getModel()
        const [firstVisibleRange] = instance.getVisibleRanges()

        if (!model || !firstVisibleRange) {
            setJsonPath([])
            return
        }

        const topLine = firstVisibleRange.startLineNumber

        const offset = model.getOffsetAt({
            lineNumber: topLine,
            column: model.getLineMaxColumn(topLine)
        })

        const nextPath = describeJsonPath(documentTextRef.current, offset, documentValueRef.current)

        setJsonPath((currentPath) =>
            currentPath.length === nextPath.length &&
            currentPath.every((segment, index) => segment === nextPath[index])
                ? currentPath
                : nextPath
        )
    }

    const handleMount: OnMount = (instance, monaco) => {
        if (isJson) {
            const addRepairAction = () =>
                instance.addAction({
                    id: REPAIR_ACTION_ID,
                    label: t('bolt.text.json-repair'),
                    contextMenuGroupId: '1_modification',
                    contextMenuOrder: 1.32,
                    run: (target) => {
                        const result = repairJsonInEditor(target as editor.IStandaloneCodeEditor)

                        notifications.show({
                            color: RESULT_COLORS[result].color,
                            message: RESULT_COLORS[result].message(),
                            title: t('bolt.text.json-repair')
                        })
                    }
                })

            // Подпись пункта меню фиксируется при регистрации: после смены языка регистрируем заново.
            let repairAction = addRepairAction()
            const relabelRepairAction = () => {
                repairAction.dispose()
                repairAction = addRepairAction()
            }
            i18n.on('languageChanged', relabelRepairAction)
            instance.onDidDispose(() => {
                i18n.off('languageChanged', relabelRepairAction)
                repairAction.dispose()
            })
        }

        if (showJsonPath) {
            syncDocumentSnapshot(instance)
            updateJsonPath(instance)

            instance.onDidScrollChange(() => updateJsonPath(instance))
            instance.onDidChangeModelContent(() => {
                syncDocumentSnapshot(instance)
                updateJsonPath(instance)
            })
        }

        onMount?.(instance, monaco)
    }

    return (
        <Box className={styles.root}>
            {showJsonPath && (
                <Box className={styles.pathBar}>
                    <Text c="dimmed" ff="monospace" size="xs" truncate="end">
                        {jsonPath.map((segment, index) => (
                            <Fragment key={`${index}-${segment}`}>
                                {index > 0 && <span className={styles.pathSeparator}> › </span>}
                                <span
                                    className={
                                        index === jsonPath.length - 1
                                            ? styles.pathSegmentActive
                                            : undefined
                                    }
                                >
                                    {segment}
                                </span>
                            </Fragment>
                        ))}
                    </Text>
                </Box>
            )}

            <Editor
                defaultLanguage={defaultLanguage}
                language={language}
                loading={<LoaderModalShared mih="100%" />}
                onMount={handleMount}
                theme={colorScheme === 'light' ? MONACO_LIGHT_THEME_NAME : MONACO_THEME_NAME}
                {...rest}
                options={{ ...BASE_MONACO_OPTIONS, ...options }}
                wrapperProps={{
                    ...wrapperProps,
                    className: clsx(styles.editorWrapper, wrapperProps?.className)
                }}
            />

            {footer}
        </Box>
    )
}

export { styles as editorClasses }
