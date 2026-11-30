import type { MRT_Localization } from '@kastov/mantine-react-table-open'

import { MRT_Localization_FA } from '@kastov/mantine-react-table-open/locales/fa/index.esm.mjs'
import { MRT_Localization_RU } from '@kastov/mantine-react-table-open/locales/ru/index.esm.mjs'
import { MRT_Localization_ZH_HANS } from '@kastov/mantine-react-table-open/locales/zh-Hans/index.esm.mjs'

const MRT_LOCALIZATIONS: Record<string, MRT_Localization> = {
    fa: MRT_Localization_FA,
    ru: MRT_Localization_RU,
    zh: MRT_Localization_ZH_HANS
}

// Подписи таблиц на языке панели; для английского — встроенные.
export const getMrtLocalization = (language: string) => MRT_LOCALIZATIONS[language.split('-')[0]]
