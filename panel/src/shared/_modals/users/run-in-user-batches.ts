import { notifications } from '@mantine/notifications'
import { t } from 'i18next'

// Все bulk-эндпоинты клиентов принимают не больше 500 ID за запрос.
const USER_BATCH_SIZE = 500

/**
 * Отправляет выбранных клиентов пачками по очереди. На первой ошибке останавливается и
 * говорит, сколько уже обработано: успешные пачки не повторяются, а продление срока
 * не применяется дважды.
 */
export async function runInUserBatches(
    userIds: number[],
    send: (batch: number[]) => Promise<unknown>
): Promise<void> {
    let processed = 0
    for (let start = 0; start < userIds.length; start += USER_BATCH_SIZE) {
        const batch = userIds.slice(start, start + USER_BATCH_SIZE)
        try {
            await send(batch)
        } catch {
            // Причину уже показал обработчик мутации; здесь — сколько успели.
            if (processed > 0) {
                notifications.show({
                    message: t('bolt.toast.batch-partial', {
                        processed,
                        total: userIds.length
                    }),
                    color: 'red'
                })
            }
            return
        }
        processed += batch.length
    }
}
