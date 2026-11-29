import dayjs from 'dayjs'
import duration from 'dayjs/plugin/duration'
import relativeTime from 'dayjs/plugin/relativeTime'
import { t } from 'i18next'

dayjs.extend(duration)
dayjs.extend(relativeTime)

// Сокращения единиц на языке панели; целые части — вниз, иначе 1 д 14 ч читались как 2 д.
const unit = (value: number, key: 'day' | 'hour' | 'minute' | 'second') =>
    `${Math.floor(value)} ${t(`bolt.units.${key}`)}`

export function getXrayUptimeUtil(uptimeInSeconds: number): string {
    const duration = dayjs.duration(uptimeInSeconds, 'seconds')

    if (duration.asDays() >= 1) return unit(duration.asDays(), 'day')
    if (duration.asHours() >= 1) return unit(duration.asHours(), 'hour')
    if (duration.asMinutes() >= 1) return unit(duration.asMinutes(), 'minute')

    return unit(Math.max(0, duration.asSeconds()), 'second')
}

export function formatDurationUtil(uptimeInSeconds: number): string {
    const d = dayjs.duration(uptimeInSeconds, 'seconds')
    return [
        unit(d.asDays(), 'day'),
        unit(d.hours(), 'hour'),
        unit(d.minutes(), 'minute'),
        unit(d.seconds(), 'second')
    ].join(' ')
}
