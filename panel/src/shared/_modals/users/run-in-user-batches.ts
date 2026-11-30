import { notifications } from '@mantine/notifications'
import { t } from 'i18next'

import { useUsersTableSelectionStore } from '@entities/dashboard/users/users-table-selection'

// Все bulk-эндпоинты клиентов принимают не больше 500 ID за запрос.
const USER_BATCH_SIZE = 500

/**
 * Отправляет выбранных клиентов пачками по очереди. На первой ошибке останавливается,
 * говорит, сколько уже обработано, и снимает обработанных с выбора: повтор в том же окне
 * не продлевает их срок второй раз. Возвращает true, если прошли все пачки.
 */
export async function runInUserBatches(
    userIds: number[],
    send: (batch: number[]) => Promise<unknown>
): Promise<boolean> {
    let processed = 0
    for (let start = 0; start < userIds.length; start += USER_BATCH_SIZE) {
        const batch = userIds.slice(start, start + USER_BATCH_SIZE)
        try {
            await send(batch)
        } catch {
            // Причину уже показал обработчик мутации; здесь — сколько успели.
            if (processed > 0) {
                const processedIds = new Set(userIds.slice(0, processed).map(String))
                useUsersTableSelectionStore
                    .getState()
                    .actions.setTableSelection((selection) =>
                        Object.fromEntries(
                            Object.entries(selection).filter(([id]) => !processedIds.has(id))
                        )
                    )
                notifications.show({
                    message: t('bolt.toast.batch-partial', {
                        processed,
                        total: userIds.length
                    }),
                    color: 'red'
                })
            }
            return false
        }
        processed += batch.length
    }
    return true
}
