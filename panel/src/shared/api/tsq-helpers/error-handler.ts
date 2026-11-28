import { notifications } from '@mantine/notifications'
import { isAxiosError } from 'axios'
import { consola } from 'consola/browser'

import { requestErrorMessage } from '../helpers'

const BYPASS_ERROR_STATUSES = [401, 403]

export function errorHandler(error: unknown) {
    if (isAxiosError(error) && error.response) {
        if (BYPASS_ERROR_STATUSES.includes(error.response.status)) {
            return
        }
    } else {
        // Нет ответа (сеть) или ответ не прошёл схему: подробности — в консоль, человеку — общий текст.
        consola.error(error)
    }

    notifications.show({ message: requestErrorMessage(error), color: 'red' })
}
