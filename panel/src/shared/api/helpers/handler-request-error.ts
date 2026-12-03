import { ERRORS } from '@remnawave/backend-contract'
import { isAxiosError } from 'axios'
import { consola } from 'consola/browser'
import i18n from 'i18next'
import { ZodError } from 'zod'

// Ответ валидации без кода ошибки: так его отдаёт ZodValidationPipe бэкенда.
const VALIDATION_FAILED_MESSAGE = 'Validation failed'

// Стандартный текст каждого кода. Другой текст с тем же кодом — подробности причины
// (ошибка конфига Xray, плагина, списка), их перевод кода не должен прятать.
const DEFAULT_ERROR_MESSAGES = new Map<string, string>(
    Object.values(ERRORS).map((error) => [error.code, error.message])
)

/**
 * Текст ошибки на языке панели по коду бэкенда. Для кода без перевода (английский,
 * новый код из upstream) остаётся текст бэкенда.
 */
export function translateApiError(data: { errorCode?: string; message?: string } | undefined) {
    // Без текста в ответе (например, HTML-страница прокси при 502) — общий текст на языке панели.
    const message = data?.message || i18n.t('bolt.toast.unknown-error')
    if (data?.errorCode) {
        const translated = i18n.t(`bolt.api-errors.${data.errorCode}`, { defaultValue: message })
        const defaultMessage = DEFAULT_ERROR_MESSAGES.get(data.errorCode)
        if (translated !== message && defaultMessage && message !== defaultMessage) {
            return `${translated}: ${message}`
        }
        return translated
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
