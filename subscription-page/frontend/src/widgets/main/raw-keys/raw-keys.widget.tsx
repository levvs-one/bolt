import { ActionIcon, CopyButton, Image, ScrollArea, Stack, Text } from '@mantine/core'
import { modals } from '@mantine/modals'
import { IconCheck, IconCopy, IconKey, IconQrcode } from '@tabler/icons-react'
import { renderSVG } from 'uqr'

import { useTranslation } from '@shared/hooks'
import { vibrate } from '@shared/utils/vibrate'

import { useSubscription } from '@entities/subscription-info-store'

import classes from './raw-keys.module.css'

// QR всегда тёмный на белом: светлый код на тёмном фоне не читают многие сканеры.
const QR_DARK = '#1d1d1f'
const QR_LIGHT = '#ffffff'
const ICON_SIZE = 20
const ACTION_ICON_SIZE = 18
const ICON_STROKE = 1.75
// Длинный список ключей прокручивается внутри группы, а не растягивает страницу.
const LIST_MAX_HEIGHT = 300

interface ParsedLink {
    fullLink: string
    name: string
}

const parseLinks = (links: string[]): ParsedLink[] => {
    return links.map((link) => {
        const hashIndex = link.lastIndexOf('#')
        let name = 'Unknown'

        if (hashIndex !== -1) {
            const encodedName = link.substring(hashIndex + 1)
            try {
                name = decodeURIComponent(encodedName)
            } catch {
                name = encodedName
            }
        }

        return {
            name,
            fullLink: link
        }
    })
}

export const RawKeysWidget = () => {
    const { t, baseTranslations } = useTranslation()
    const subscription = useSubscription()

    if (subscription.links.length === 0) return null

    const parsedLinks = parseLinks(subscription.links)

    const handleShowQr = (link: ParsedLink) => {
        const qrCode = renderSVG(link.fullLink, {
            whiteColor: QR_LIGHT,
            blackColor: QR_DARK
        })

        modals.open({
            centered: true,
            title: link.name,
            children: (
                <Stack align="center" gap={12}>
                    <Image
                        className={classes.qr}
                        src={`data:image/svg+xml;utf8,${encodeURIComponent(qrCode)}`}
                    />
                    <Text fw={500} size="md" ta="center">
                        {t(baseTranslations.scanToImport)}
                    </Text>
                </Stack>
            )
        })
    }

    return (
        <div className={classes.group}>
            <div className={classes.header}>
                <span className={classes.title}>{t(baseTranslations.connectionKeysHeader)}</span>
                <span className={classes.count}>{parsedLinks.length}</span>
            </div>

            <ScrollArea.Autosize mah={LIST_MAX_HEIGHT} scrollbars="y">
                {parsedLinks.map((link) => (
                    <div className={classes.row} key={link.fullLink}>
                        <IconKey size={ICON_SIZE} stroke={ICON_STROKE} />
                        <span className={classes.label}>{link.name}</span>
                        <CopyButton value={link.fullLink}>
                            {({ copied, copy }) => (
                                <ActionIcon
                                    aria-label={t(baseTranslations.copyLink)}
                                    onClick={() => {
                                        vibrate('drop')
                                        copy()
                                    }}
                                    size={36}
                                    variant="subtle"
                                >
                                    {copied ? (
                                        <IconCheck size={ACTION_ICON_SIZE} stroke={ICON_STROKE} />
                                    ) : (
                                        <IconCopy size={ACTION_ICON_SIZE} stroke={ICON_STROKE} />
                                    )}
                                </ActionIcon>
                            )}
                        </CopyButton>
                        <ActionIcon
                            aria-label={t(baseTranslations.scanQrCode)}
                            onClick={() => {
                                vibrate('tap')
                                handleShowQr(link)
                            }}
                            size={36}
                            variant="subtle"
                        >
                            <IconQrcode size={ACTION_ICON_SIZE} stroke={ICON_STROKE} />
                        </ActionIcon>
                    </div>
                ))}
            </ScrollArea.Autosize>
        </div>
    )
}
