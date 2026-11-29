import { Prisma } from '@prisma/client';

import { ERRORS } from '@libs/contracts/constants';

/** Внешний ключ таблицы — на что он указывает, когда записи нет. */
const NOT_FOUND_BY_CONSTRAINT: Record<string, (typeof ERRORS)[keyof typeof ERRORS]> = {
    internal_squad_members_internal_squad_uuid_fkey: ERRORS.INTERNAL_SQUAD_NOT_FOUND,
    users_external_squad_uuid_fkey: ERRORS.EXTERNAL_SQUAD_NOT_FOUND,
    internal_squad_inbounds_inbound_uuid_fkey: ERRORS.INBOUND_NOT_FOUND,
    internal_squad_host_exclusions_squad_uuid_fkey: ERRORS.INTERNAL_SQUAD_NOT_FOUND,
    internal_squad_host_links_squad_uuid_fkey: ERRORS.INTERNAL_SQUAD_NOT_FOUND,
    nodes_active_config_profile_uuid_fkey: ERRORS.CONFIG_PROFILE_NOT_FOUND,
    config_profile_inbounds_to_nodes_config_profile_inbound_uu_fkey: ERRORS.INBOUND_NOT_FOUND,
    nodes_active_plugin_uuid_fkey: ERRORS.NODE_PLUGIN_NOT_FOUND,
    nodes_provider_uuid_fkey: ERRORS.INFRA_PROVIDER_NOT_FOUND,
    hosts_to_nodes_node_uuid_fkey: ERRORS.NODE_NOT_FOUND,
    hosts_xray_json_template_uuid_fkey: ERRORS.SUBSCRIPTION_TEMPLATE_NOT_FOUND,
    external_squads_templates_template_uuid_fkey: ERRORS.SUBSCRIPTION_TEMPLATE_NOT_FOUND,
    external_squads_subpage_config_uuid_fkey: ERRORS.SUBSCRIPTION_PAGE_CONFIG_NOT_FOUND,
};

const FOREIGN_KEY_RE = /([a-z_]+_fkey)/;

/**
 * Запрос сослался на запись, которой нет: база отвечает нарушением внешнего ключа,
 * и без этого разбора человек видел «ошибку сервера» вместо «сквад не найден».
 */
export function missingReferenceError(error: unknown) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return null;

    const constraint = FOREIGN_KEY_RE.exec(error.message)?.[1];
    return constraint ? (NOT_FOUND_BY_CONSTRAINT[constraint] ?? null) : null;
}
