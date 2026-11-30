import { z } from 'zod';

import { SUBSCRIPTION_TEMPLATE_TYPE } from '../constants';
import { ALPN, INTERNAL_SQUADS_MODE, MIHOMO_IP_VERSION, SECURITY_LAYERS } from '../constants/hosts';
import { HostMapperSchema } from './host-mapper';

export const HostsSchema = z.object({
    uuid: z.uuid(),
    viewPosition: z.int(),
    remark: z.string(),
    address: z.string(),
    port: z.int(),
    path: z.string().nullable(),
    sni: z.string().nullable(),
    host: z.string().nullable(),
    alpn: z.enum(ALPN).nullable(),
    fingerprint: z.string().nullable(),
    isDisabled: z.boolean(),
    securityLayer: z.enum(SECURITY_LAYERS).default(SECURITY_LAYERS.DEFAULT),
    xhttpExtraParams: z.nullable(z.unknown()),
    muxParams: z.nullable(z.unknown()),
    sockoptParams: z.nullable(z.unknown()),
    finalMask: z.nullable(z.unknown()),

    inbound: z.object({
        configProfileUuid: z.uuid().nullable(),
        configProfileInboundUuid: z.uuid().nullable(),
    }),

    serverDescription: z.string().max(30).nullable(),
    tags: z.array(z.string()).default([]),
    isHidden: z.boolean().default(false),
    overrideSniFromAddress: z.boolean().default(false),
    keepSniBlank: z.boolean().default(false),
    vlessRouteId: z.int().min(0).max(65535).nullable(),
    pinnedPeerCertSha256: z.string().nullable(),
    verifyPeerCertByName: z.string().nullable(),
    shuffleHost: z.boolean(),
    mihomoX25519: z.boolean(),
    mihomoIpVersion: z.enum(MIHOMO_IP_VERSION).nullable(),

    nodes: z.array(z.uuid()),
    xrayJsonTemplateUuid: z.uuid().nullable(),
    excludeFromSubscriptionTypes: z.array(z.enum(SUBSCRIPTION_TEMPLATE_TYPE)),
    mapper: HostMapperSchema,

    internalSquads: z.object({
        mode: z.enum(INTERNAL_SQUADS_MODE),
        squads: z.array(z.uuid()),
    }),
});

const CERTIFICATE_SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/i;

export const HostCertificatePinSchema = z
    .string()
    .trim()
    .refine(
        (value) =>
            value === '' ||
            value
                .split(',')
                .every((pin) =>
                    CERTIFICATE_SHA256_HEX_PATTERN.test(pin.trim().replaceAll(':', '')),
                ),
        'Certificate pins must be comma-separated SHA-256 fingerprints in hexadecimal form',
    );

export const HostInternalSquadsSchema = z
    .object({
        mode: z.enum(INTERNAL_SQUADS_MODE),
        squads: z.array(z.uuid()),
    })
    .refine((v) => v.mode !== INTERNAL_SQUADS_MODE.ALLOW_ONLY || v.squads.length > 0, {
        error: 'At least one internal squad is required in ALLOW_ONLY mode',
        path: ['squads'],
    });

/**
 * Адрес, SNI и Host хоста попадают в ссылку как голые домены. Вставленные из браузера со
 * схемой или путём, они сломали бы её, поэтому те срезаются; части списка через запятую — каждая.
 */
export const HostDomainSchema = z.string().transform((address) =>
    address
        .split(',')
        .map((part) =>
            part
                .trim()
                .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
                .replace(/\/.*$/, ''),
        )
        .join(','),
);

const HostIpv6Schema = z.ipv6();

export const HostAddressSchema = HostDomainSchema.transform((address) =>
    address
        .split(',')
        .map((part) => {
            const domain = part.replace(/[?#].*$/, '');
            const ipv6 = domain.match(/^\[([^\]]+)\](?::\d+)?$/)?.[1];
            if (ipv6 && HostIpv6Schema.safeParse(ipv6).success) return ipv6;
            if (HostIpv6Schema.safeParse(domain).success) return domain;
            return domain.replace(/:\d+$/, '');
        })
        .join(','),
).refine(
    (address) =>
        address
            .split(',')
            .every(
                (part) =>
                    HostIpv6Schema.safeParse(part).success || /^[\p{L}\p{N}._*-]+$/u.test(part),
            ),
    'Host must contain valid hostnames or IPv6 addresses without empty list entries',
);
