import { Card, Checkbox, Divider, Group, Stack, Text, ThemeIcon } from '@mantine/core'
import { UseFormReturnType } from '@mantine/form'
import { TSubscriptionPageRawConfig } from '@remnawave/subscription-page-types'
import { IconPalette } from '@tabler/icons-react'
import { useTranslation } from 'react-i18next'
import { TbUserCircle } from 'react-icons/tb'

import { BaseOverlayHeader } from '@shared/ui/overlays/base-overlay-header'

import styles from '../subpage-config-visual-editor.module.css'

// Страница подписки Bolt рисует блоки одним видом и учитывает только «скрыт»: остальные
// варианты оформления из upstream ничего бы не меняли.
const SHOWN_INFO_BLOCK = 'expanded'
const HIDDEN_INFO_BLOCK = 'hidden'

interface IProps {
    form: UseFormReturnType<TSubscriptionPageRawConfig>
}

export function UiConfigBlockComponent({ form }: IProps) {
    const { t } = useTranslation()
    const isInfoShown = form.getValues().uiConfig.subscriptionInfoBlockType !== HIDDEN_INFO_BLOCK

    return (
        <Card className={styles.sectionCard} p="lg" radius="lg">
            <Stack gap="md">
                <BaseOverlayHeader
                    iconColor="yellow"
                    IconComponent={IconPalette}
                    iconSize={20}
                    iconVariant="soft"
                    title={t('subpage-config-visual-editor.widget.ui-configuration')}
                    titleOrder={5}
                />

                <Divider className={styles.divider} />

                <Checkbox.Card
                    defaultChecked={isInfoShown}
                    key={form.key('uiConfig.subscriptionInfoBlockType')}
                    onChange={(checked) =>
                        form.setFieldValue(
                            'uiConfig.subscriptionInfoBlockType',
                            checked ? SHOWN_INFO_BLOCK : HIDDEN_INFO_BLOCK
                        )
                    }
                    p="md"
                    radius="md"
                >
                    <Group justify="space-between" wrap="nowrap">
                        <Group gap="sm" wrap="nowrap">
                            <ThemeIcon color="cyan" size="lg" variant="soft">
                                <TbUserCircle size={20} />
                            </ThemeIcon>
                            <Text fw={600} size="sm">
                                {t('bolt.text.show-info-block')}
                            </Text>
                        </Group>
                        <Checkbox.Indicator color="cyan.8" size="md" />
                    </Group>
                </Checkbox.Card>
            </Stack>
        </Card>
    )
}
