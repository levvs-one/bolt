import { TSubscriptionPagePlatformKey } from '@remnawave/subscription-page-types'
import {
    BoltLinksWidget,
    BoltStatusWidget,
    InstallationGuideConnector,
    RawKeysWidget
} from '@widgets/main'

import { Page, BoltLogo } from '@shared/ui'
import { LanguagePicker } from '@shared/ui/language-picker/language-picker.shared'

import { useAppConfig, useAppConfigStoreActions, useCurrentLang } from '@entities/app-config-store'

import classes from './main.page.module.css'

interface IMainPageComponentProps {
    isMobile: boolean
    platform: TSubscriptionPagePlatformKey | undefined
}

// Логотип и поддержка по умолчанию ведут в документацию Remnawave (поддержка — на
// несуществующий dummy.docs.rw). Вместо логотипа знак Bolt, строку поддержки не показываем.
const PLACEHOLDER_HOST = 'docs.rw'

export const MainPageComponent = ({ isMobile, platform }: IMainPageComponentProps) => {
    const config = useAppConfig()
    const currentLang = useCurrentLang()
    const { setLanguage } = useAppConfigStoreActions()

    const logoUrl = config.brandingSettings.logoUrl
    const hasCustomLogo = Boolean(logoUrl) && !logoUrl.includes(PLACEHOLDER_HOST)
    const { supportUrl } = config.brandingSettings
    const hasSupport = supportUrl !== '' && !supportUrl.includes(PLACEHOLDER_HOST)

    const hasPlatformApps = Object.fromEntries(
        Object.entries(config.platforms).map(([key, value]) => [key, Boolean(value?.apps.length)])
    ) as Record<TSubscriptionPagePlatformKey, boolean>
    const hasApps = Object.values(hasPlatformApps).some(Boolean)

    return (
        <Page>
            <header className={classes.header}>
                <div className={classes.brand}>
                    {hasCustomLogo ? (
                        <img alt="" className={classes.logo} src={logoUrl} />
                    ) : (
                        <BoltLogo className={classes.logo} />
                    )}
                    <span className={classes.title}>{config.brandingSettings.title}</span>
                </div>
                <LanguagePicker
                    currentLang={currentLang}
                    locales={config.locales}
                    onLanguageChange={setLanguage}
                />
            </header>

            <main className={classes.content}>
                {config.uiConfig.subscriptionInfoBlockType !== 'hidden' && <BoltStatusWidget />}

                {hasApps && (
                    <InstallationGuideConnector
                        hasPlatformApps={hasPlatformApps}
                        platform={platform}
                    />
                )}

                <BoltLinksWidget
                    hideGetLink={config.baseSettings.hideGetLinkButton}
                    supportUrl={hasSupport ? supportUrl : ''}
                />

                <RawKeysWidget isMobile={isMobile} />
            </main>
        </Page>
    )
}
