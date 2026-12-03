import { TSubscriptionPageLanguageCode } from '@remnawave/subscription-page-types'

// Подписи интерфейса Bolt, которых нет в базовых переводах конфига страницы подписки.
const TEXTS = {
    en: {
        platform: 'Device',
        recommended: 'Recommended',
        support: 'Support',
        qr: 'QR code',
        errorTitle: 'Something went wrong',
        errorDescription: 'Try refreshing the page.',
        errorRefresh: 'Refresh the page',
        copyFailed: 'Could not copy the link'
    },
    ru: {
        platform: 'Устройство',
        recommended: 'Рекомендуем',
        support: 'Поддержка',
        qr: 'QR-код',
        errorTitle: 'Что-то пошло не так',
        errorDescription: 'Попробуйте обновить страницу.',
        errorRefresh: 'Обновить страницу',
        copyFailed: 'Не удалось скопировать ссылку'
    },
    zh: {
        platform: '设备',
        recommended: '推荐',
        support: '支持',
        qr: '二维码',
        errorTitle: '出了点问题',
        errorDescription: '请尝试刷新页面。',
        errorRefresh: '刷新页面',
        copyFailed: '无法复制链接'
    },
    fa: {
        platform: 'دستگاه',
        recommended: 'پیشنهادی',
        support: 'پشتیبانی',
        qr: 'کد QR',
        errorTitle: 'مشکلی پیش آمد',
        errorDescription: 'صفحه را دوباره بارگذاری کنید.',
        errorRefresh: 'بارگذاری دوباره صفحه',
        copyFailed: 'کپی پیوند انجام نشد'
    },
    fr: {
        platform: 'Appareil',
        recommended: 'Recommandé',
        support: 'Assistance',
        qr: 'Code QR',
        errorTitle: 'Un problème est survenu',
        errorDescription: 'Essayez d’actualiser la page.',
        errorRefresh: 'Actualiser la page',
        copyFailed: 'Impossible de copier le lien'
    }
} as const

type TBoltTextKey = keyof (typeof TEXTS)['en']

export function boltText(key: TBoltTextKey, lang: TSubscriptionPageLanguageCode) {
    const dictionary = lang in TEXTS ? TEXTS[lang as keyof typeof TEXTS] : TEXTS.en
    return dictionary[key]
}
