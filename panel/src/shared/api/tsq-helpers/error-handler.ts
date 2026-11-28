import { notifications } from '@mantine/notifications'
import { isAxiosError } from 'axios'
import { consola } from 'consola/browser'
import i18n from 'i18next'

import { translateApiError } from '../helpers'

const BYPASS_ERROR_STATUSES = [401, 403]

export function errorHandler(error: unknown) {
    if (isAxiosError(error) && error.response) {
        if (BYPASS_ERROR_STATUSES.includes(error.response.status)) {
            return
        }

        notifications.show({ message: translateApiError(error.response.data), color: 'red' })
        return
    }

    // Нет ответа (сеть) или ответ не прошёл схему: подробности — в консоль, человеку — общий текст.
    consola.error(error)
    notifications.show({ message: i18n.t('bolt.toast.unknown-error'), color: 'red' })
}
