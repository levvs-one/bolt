import { isAxiosError } from 'axios'
import { consola } from 'consola/browser'
import i18n from 'i18next'
import { ZodError } from 'zod'

// Ответ валидации без кода ошибки: так его отдаёт ZodValidationPipe бэкенда.
const VALIDATION_FAILED_MESSAGE = 'Validation failed'

/**
 * Текст ошибки на языке панели по коду бэкенда. Для кода без перевода (английский,
 * новый код из upstream) остаётся текст бэкенда.
 */
export function translateApiError(data: { errorCode?: string; message?: string } | undefined) {
    const message = data?.message || 'Request failed'
    if (data?.errorCode) {
        return i18n.t(`bolt.api-errors.${data.errorCode}`, { defaultValue: message })
    }
    if (message === VALIDATION_FAILED_MESSAGE) {
        return i18n.t('bolt.api-errors.validation', { defaultValue: message })
    }
    return message
}

/** Текст для уведомления о любой ошибке запроса: без ответа сервера — общий. */
export function requestErrorMessage(error: unknown) {
    if (isAxiosError(error) && error.response) {
        return translateApiError(error.response.data)
    }
    return i18n.t('bolt.toast.unknown-error')
}

/** Handle request errors */
export function handleRequestError(error: unknown): never {
    if (isAxiosError(error)) {
        const errorData = error.response?.data
        const enhancedError = new Error(translateApiError(errorData))
        // Статус рядом с телом ответа: общий ответ вроде «Forbidden» без кода ошибки
        // различим только по нему.
        enhancedError.cause = {
            ...(typeof errorData === 'object' ? errorData : {}),
            httpStatus: error.response?.status
        }
        throw enhancedError
    }

    if (error instanceof ZodError) {
        consola.error(error.format())
        // Сырой JSON списка ошибок в уведомлении не читается: поле и причина каждой ошибки.
        const message = error.issues
            .map((issue) => [issue.path.join('.'), issue.message].filter(Boolean).join(': '))
            .join('; ')
        throw new Error(message, { cause: error })
    }

    consola.log(error)

    throw error
}
