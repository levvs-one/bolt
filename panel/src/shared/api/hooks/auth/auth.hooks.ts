import { notifications } from '@mantine/notifications'
import {
    LoginCommand,
    OAuth2AuthorizeCommand,
    OAuth2CallbackCommand,
    RegisterCommand,
    VerifyPasskeyAuthenticationCommand
} from '@remnawave/backend-contract'
import { t } from 'i18next'

import { setToken } from '@entities/auth/session-store'

import { createMutationHook } from '../../tsq-helpers'

export const AUTH_QUERY_KEY = 'auth'

const HTTP_UNAUTHORIZED = 401
const HTTP_FORBIDDEN = 403

export const useLogin = createMutationHook({
    endpoint: LoginCommand.TSQ_url,
    bodySchema: LoginCommand.RequestBodySchema,
    responseSchema: LoginCommand.ResponseSchema,
    requestMethod: LoginCommand.endpointDetails.REQUEST_METHOD,
    rMutationParams: {
        onSuccess: (data) => {
            setToken({ token: data.accessToken })
        },
        onError: (error) => {
            // Бэкенд на неверный логин или пароль отвечает общим «Forbidden» без кода.
            const status = (error.cause as undefined | { httpStatus?: number })?.httpStatus
            const isWrongCredentials = status === HTTP_UNAUTHORIZED || status === HTTP_FORBIDDEN
            notifications.show({
                message: isWrongCredentials ? t('bolt.toast.wrong-credentials') : error.message,
                color: 'red'
            })
        }
    }
})

export const useRegister = createMutationHook({
    endpoint: RegisterCommand.TSQ_url,
    bodySchema: RegisterCommand.RequestBodySchema,
    responseSchema: RegisterCommand.ResponseSchema,
    requestMethod: RegisterCommand.endpointDetails.REQUEST_METHOD,
    rMutationParams: {
        onSuccess: (data) => {
            notifications.show({
                message: t('bolt.toast.user-registered'),
                color: 'teal'
            })
            setToken({ token: data.accessToken })
        },
        onError: (error) => {
            notifications.show({
                message: error.message,
                color: 'red'
            })
        }
    }
})

export const useOauth2Callback = createMutationHook({
    endpoint: OAuth2CallbackCommand.TSQ_url,
    bodySchema: OAuth2CallbackCommand.RequestBodySchema,
    responseSchema: OAuth2CallbackCommand.ResponseSchema,
    requestMethod: OAuth2CallbackCommand.endpointDetails.REQUEST_METHOD,
    rMutationParams: {
        onSuccess: (data) => {
            setToken({ token: data.accessToken })
        }
    }
})

export const useOAuth2Authorize = createMutationHook({
    endpoint: OAuth2AuthorizeCommand.TSQ_url,
    bodySchema: OAuth2AuthorizeCommand.RequestBodySchema,
    responseSchema: OAuth2AuthorizeCommand.ResponseSchema,
    requestMethod: OAuth2AuthorizeCommand.endpointDetails.REQUEST_METHOD,
    rMutationParams: {
        onError: (error) => {
            notifications.show({
                message: error.message,
                color: 'red'
            })
        }
    }
})

export const usePasskeyAuthenticationVerify = createMutationHook({
    endpoint: VerifyPasskeyAuthenticationCommand.TSQ_url,
    bodySchema: VerifyPasskeyAuthenticationCommand.RequestBodySchema,
    responseSchema: VerifyPasskeyAuthenticationCommand.ResponseSchema,
    requestMethod: VerifyPasskeyAuthenticationCommand.endpointDetails.REQUEST_METHOD,
    rMutationParams: {
        onSuccess: (data) => {
            notifications.show({
                message: t('bolt.toast.passkey-authenticated'),
                color: 'teal'
            })

            setToken({ token: data.accessToken })
        }
    }
})
