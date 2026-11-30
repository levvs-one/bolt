import 'dayjs/locale/fa'
import 'dayjs/locale/ru'
import 'dayjs/locale/zh'
import dayjs from 'dayjs'
import i18n from 'i18next'
import LanguageDetector from 'i18next-browser-languagedetector'
import HttpApi from 'i18next-http-backend'
import { initReactI18next } from 'react-i18next'
import { z } from 'zod'
import { en, fa, ru, zhCN } from 'zod/locales'

// Тексты ошибок валидации схем контракта — на языке панели, а не всегда по-английски.
const ZOD_LOCALES: Record<string, () => Parameters<typeof z.config>[0]> = { en, fa, ru, zh: zhCN }

// Язык и направление страницы — из выбранного языка, в том числе после перезагрузки:
// DirectionProvider берёт направление из <html dir> при монтировании.
i18n.on('languageChanged', (language) => {
    document.documentElement.lang = language
    document.documentElement.dir = i18n.dir(language)
    z.config((ZOD_LOCALES[language] ?? en)())
    // Месяцы и дни недели в датах без явной локали — на языке панели.
    dayjs.locale(language)
})

i18n.use(initReactI18next)
    .use(LanguageDetector)
    .use(HttpApi)
    .init({
        fallbackLng: 'en',
        debug: process.env.NODE_ENV === 'development',
        defaultNS: ['remnawave'],
        ns: ['remnawave'],
        detection: {
            order: ['localStorage', 'navigator', 'htmlTag', 'path', 'subdomain'],
            convertDetectedLanguage: (lng) => (lng.includes('-') ? lng.split('-')[0] : lng)
        },
        load: 'languageOnly',
        preload: ['en', 'ru', 'fa', 'zh'],
        backend: {
            loadPath: '/locales/{{lng}}/{{ns}}.json'
        },
        interpolation: {
            escapeValue: false
        },
        react: {
            useSuspense: true
        }
    })

export default i18n
