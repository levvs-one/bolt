import { TSubscriptionPageLanguageCode } from '@remnawave/subscription-page-types'
import { Button, Container, Group, Text, Title } from '@mantine/core'
import { useNavigate } from 'react-router'

import { boltText } from '@shared/constants/bolt-texts'

import classes from './ServerError.module.css'

export function ErrorPageComponent() {
    const navigate = useNavigate()
    // Страница ошибки может открыться до загрузки конфига: язык — из браузера.
    const lang = navigator.language.split('-')[0] as TSubscriptionPageLanguageCode

    const handleRefresh = () => {
        navigate(0)
    }

    return (
        <div className={classes.root}>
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
