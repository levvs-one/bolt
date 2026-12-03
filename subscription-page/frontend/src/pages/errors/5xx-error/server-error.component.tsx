import { Button, Container, Group, Text, Title } from '@mantine/core'
import { TSubscriptionPageLanguageCode } from '@remnawave/subscription-page-types'
import { useNavigate } from 'react-router'

import { boltText } from '@shared/constants/bolt-texts'

import {
    detectPreferredLanguage,
    useCurrentLang,
    useIsConfigLoaded
} from '@entities/app-config-store'

import classes from './ServerError.module.css'

export function ErrorPageComponent() {
    const navigate = useNavigate()
    const currentLang = useCurrentLang()
    const isConfigLoaded = useIsConfigLoaded()
    // До загрузки конфига выбранного языка в сторе ещё нет: берём сохранённый или браузерный.
    const lang = (
        isConfigLoaded ? currentLang : (detectPreferredLanguage() ?? currentLang)
    ) as TSubscriptionPageLanguageCode

    const handleRefresh = () => {
        navigate(0)
    }

    return (
        <div className={classes.root} dir={lang === 'fa' ? 'rtl' : 'ltr'}>
            <Container>
                <div className={classes.label}>500</div>
                <Title className={classes.title}>{boltText('errorTitle', lang)}</Title>
                <Text className={classes.description} size="lg" ta="center">
                    {boltText('errorDescription', lang)}
                </Text>
                <Group justify="center">
                    <Button onClick={handleRefresh} size="md" variant="outline">
                        {boltText('errorRefresh', lang)}
                    </Button>
                </Group>
            </Container>
        </div>
    )
}
