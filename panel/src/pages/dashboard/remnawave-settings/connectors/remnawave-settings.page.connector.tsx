import { useGetApiTokens, useGetRemnawaveSettings, useGetScopes } from '@shared/api/hooks'
import { LoadingScreen } from '@shared/ui/loading-screen'

import { RemnawaveSettingsPageComponent } from '../components'

export const RemnawaveSettingsConnector = () => {
    const {
        data: remnawaveSettings,
        error: remnawaveSettingsError,
        isLoading: isRemnawaveSettingsLoading
    } = useGetRemnawaveSettings()
    const {
        data: apiTokensData,
        error: apiTokensError,
        isLoading: isApiTokensLoading
    } = useGetApiTokens()
    const { data: scopes, error: scopesError, isLoading: isScopesLoading } = useGetScopes()

    // Без этих данных страницу не нарисовать: ошибку показывает экран сбоя с перезагрузкой,
    // иначе вместо неё вечно крутилась бы загрузка. Сбой фонового обновления при уже
    // загруженных данных страницу не закрывает.
    const loadError =
        (!remnawaveSettings && remnawaveSettingsError) ||
        (!apiTokensData && apiTokensError) ||
        (!scopes && scopesError)
    if (loadError) throw loadError

    if (
        isRemnawaveSettingsLoading ||
        isApiTokensLoading ||
        isScopesLoading ||
        !remnawaveSettings ||
        !apiTokensData ||
        !scopes
    ) {
        return <LoadingScreen />
    }

    return (
        <RemnawaveSettingsPageComponent
            apiTokensData={apiTokensData}
            remnawaveSettings={remnawaveSettings}
        />
    )
}
