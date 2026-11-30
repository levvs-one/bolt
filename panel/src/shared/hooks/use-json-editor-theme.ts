import { useComputedColorScheme } from '@mantine/core'
import { t } from 'i18next'
import { CustomTextDefinitions, githubDarkTheme, githubLightTheme } from 'json-edit-react'

// Просмотр JSON следует схеме панели: в светлой теме тёмный блок выглядит вставкой.
export function useJsonEditorTheme() {
    return useComputedColorScheme('dark') === 'light' ? githubLightTheme : githubDarkTheme
}

// Подписи просмотра JSON на языке панели; функции — чтобы перевод брался при отрисовке.
export const JSON_EDITOR_TEXT: CustomTextDefinitions = {
    ITEM_SINGLE: ({ size }) => t('bolt.json.items', { count: size ?? 0 }),
    ITEMS_MULTIPLE: ({ size }) => t('bolt.json.items', { count: size ?? 0 }),
    SHOW_LESS: () => t('bolt.json.show-less'),
    EMPTY_STRING: () => t('bolt.json.empty-string'),
    TOOLTIP_COPY: () => t('bolt.json.copy')
}
