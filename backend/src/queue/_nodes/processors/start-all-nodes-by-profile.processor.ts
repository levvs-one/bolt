import { Job } from 'bullmq';
import pMap from 'p-map';
import semver from 'semver';

import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, Scope } from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';

import { AxiosService } from '@common/axios/axios.service';
import { RawCacheService } from '@common/raw-cache';
import { CACHE_KEYS, CACHE_KEYS_TTL } from '@libs/contracts/constants';

import { ConfigProfileInboundEntity } from '@modules/config-profiles/entities';
import { GetResolvedIntegrationsQuery } from '@modules/node-integrations/queries/get-resolved-integrations';
import { mergeNodeIntegrations } from '@modules/node-integrations/utils';
import { NodePluginEntity } from '@modules/node-plugins/entities';
import { GetAllPluginsQuery } from '@modules/node-plugins/queries/get-all-plugins';
import { NodesEntity } from '@modules/nodes';
import { UpdateNodeCommand } from '@modules/nodes/commands/update-node';
import { FindNodesByCriteriaQuery } from '@modules/nodes/queries/find-nodes-by-criteria';
import { SumiSettingsService } from '@modules/sumi/sumi-settings.service';
import { GetPreparedConfigWithUsersQuery } from '@modules/users/queries/get-prepared-config-with-users/get-prepared-config-with-users.query';

import { NodesQueuesService } from '@queue/_nodes';

import { QUEUES_NAMES } from '../../queue.enum';
import { NODES_JOB_NAMES } from '../constants';

@Processor(
    {
        name: QUEUES_NAMES.NODES.START_ALL_BY_PROFILE,
        scope: Scope.REQUEST,
    },
    {
        concurrency: 5,
    },
)
export class StartAllNodesByProfileQueueProcessor extends WorkerHost {
    private readonly logger = new Logger(StartAllNodesByProfileQueueProcessor.name);
    private readonly CONCURRENCY: number;

    constructor(
        private readonly axios: AxiosService,
        private readonly nodesQueuesService: NodesQueuesService,
        private readonly queryBus: QueryBus,
        private readonly commandBus: CommandBus,
        private readonly rawCacheService: RawCacheService,
        private readonly sumiSettings: SumiSettingsService,
    ) {
        super();
        this.CONCURRENCY = 20;
    }

    async process(job: Job) {
        switch (job.name) {
            case NODES_JOB_NAMES.START_ALL_BY_PROFILE:
                return await this.handleStartAllNodesByProfile(job.data);
            default:
                this.logger.warn(`Job "${job.name}" is not handled.`);
                break;
        }
    }

    private async handleStartAllNodesByProfile(payload: {
        profileUuid: string;
        emitter: string;
        force?: boolean;
    }) {
        const queues = [
            this.nodesQueuesService.queues.startNode,
            this.nodesQueuesService.queues.startAllNodes,
        ];
        const connectingNodeUuids = new Set<string>();
        let processError: unknown;

        try {
            for (const queue of queues) await queue.pause();

            const findNodesByCriteriaResult = await this.queryBus.execute(
                new FindNodesByCriteriaQuery({
                    isDisabled: false,
                    activeConfigProfileUuid: payload.profileUuid,
                }),
            );

            if (!findNodesByCriteriaResult.isOk) {
                throw new Error('Failed to find nodes for profile');
            }

            const { response: nodes } = findNodesByCriteriaResult;

            const activeInboundsOnNodes = new Map<string, ConfigProfileInboundEntity>();
            const activeNodeTags = new Map<string, string[]>();

            for (const node of nodes) {
                await this.rawCacheService.delMany([
                    CACHE_KEYS.NODE_SYSTEM_STATS(node.uuid),
                    CACHE_KEYS.NODE_USERS_ONLINE(node.uuid),
                    CACHE_KEYS.NODE_XRAY_UPTIME(node.uuid),
                ]);

                if (node.activeInbounds.length === 0) {
                    this.logger.warn(
                        `No active inbounds found for node ${node.uuid} with profile ${payload.profileUuid}, disabling and clearing profile from node...`,
                    );

                    await this.commandBus.execute(
                        new UpdateNodeCommand({
                            uuid: node.uuid,
                            isDisabled: true,
                            activeConfigProfileUuid: null,
                            isConnecting: false,
                            isConnected: false,
                            lastStatusMessage: null,
                            lastStatusChange: new Date(),
                        }),
                    );

                    await this.nodesQueuesService.stopNode({
                        nodeUuid: node.uuid,
                        isNeedToBeDeleted: false,
                    });

                    continue;
                }

                this.logger.log(
                    `Node ${node.uuid} has ${node.activeInbounds.length} active inbounds.`,
                );

                const connectingResult = await this.commandBus.execute(
                    new UpdateNodeCommand({
                        uuid: node.uuid,
                        isConnecting: true,
                    }),
                );
                if (!connectingResult.isOk) {
                    throw new Error(`Failed to update connection state for node ${node.uuid}`);
                }
                connectingNodeUuids.add(node.uuid);

                for (const inbound of node.activeInbounds) {
                    if (activeInboundsOnNodes.has(inbound.tag)) {
                        continue;
                    } else {
                        activeInboundsOnNodes.set(inbound.tag, inbound);
                    }
                }

                activeNodeTags.set(
                    node.uuid,
                    node.activeInbounds.map((inbound) => inbound.tag),
                );
            }

            if (activeInboundsOnNodes.size === 0) {
                return;
            }

            const pluginsResult = await this.queryBus.execute(new GetAllPluginsQuery(true));

            if (!pluginsResult.isOk) {
                throw new Error(`Failed to get all plugins: ${pluginsResult.message}`);
            }

            const pluginsMap = new Map<string, NodePluginEntity>(
                pluginsResult.response.map((plugin) => [plugin.uuid, plugin]),
            );

            const integrationsResult = await this.queryBus.execute(
                new GetResolvedIntegrationsQuery([
                    ...new Set(nodes.flatMap((node) => node.integrationUuids)),
                ]),
            );

            if (!integrationsResult.isOk) {
                throw new Error(`Failed to resolve integrations: ${integrationsResult.message}`);
            }

            const startTime = Date.now();

            const config = await this.queryBus.execute(
                new GetPreparedConfigWithUsersQuery(
                    payload.profileUuid,
                    Array.from(activeInboundsOnNodes.values()),
                ),
            );

            this.logger.log(`Generated config for nodes by Profile in ${Date.now() - startTime}ms`);

            const mapper = async (node: NodesEntity) => {
                if (!config.isOk) {
                    throw new Error('Failed to get config');
                }

                // Ноде с ключом «Мобильной связи» или своим DNS общий конфиг профиля не подходит.
                const nodeConfig = (await this.needsOwnConfig(node.uuid))
                    ? await this.queryBus.execute(
                          new GetPreparedConfigWithUsersQuery(
                              payload.profileUuid,
                              node.activeInbounds,
                              node.uuid,
                          ),
                      )
                    : config;

                if (!nodeConfig.isOk) {
                    throw new Error('Failed to get config');
                }

                const nodeInboundTags = activeNodeTags.get(node.uuid);
                if (!nodeInboundTags) {
                    throw new Error('Failed to get active node inbounds tags');
                }
                const activeNodeInboundsTags = new Set(nodeInboundTags);

                const nodeIntegrations = mergeNodeIntegrations(
                    node.integrationUuids
                        .map((uuid) => integrationsResult.response.get(uuid))
                        .filter((integration) => integration !== undefined),
                );

                let pluginsSupported = true;
                const xrayStatusResponse = await this.axios.getNodeHealth({
                    address: node.address,
                    port: node.port,
                    proxyUrl: node.proxyUrl,
                });

                if (!xrayStatusResponse.isOk) {
                    const healthFailureResult = await this.commandBus.execute(
                        new UpdateNodeCommand({
                            uuid: node.uuid,
                            lastStatusMessage: xrayStatusResponse.message ?? null,
                            lastStatusChange: new Date(),
                            isConnected: false,
                            isConnecting: false,
                        }),
                    );

                    if (!healthFailureResult.isOk) {
                        throw new Error(`Failed to save health failure for node ${node.uuid}`);
                    }
                    connectingNodeUuids.delete(node.uuid);

                    this.logger.error(
                        `Pre-check failed. Node: ${node.uuid} – ${node.address}:${node.port}, error: ${xrayStatusResponse.message}`,
                    );

                    throw new Error(`Pre-check failed for node ${node.uuid}`);
                }

                if (
                    xrayStatusResponse.response.nodeVersion === null ||
                    xrayStatusResponse.response.nodeVersion === undefined
                ) {
                    const versionFailureResult = await this.commandBus.execute(
                        new UpdateNodeCommand({
                            uuid: node.uuid,
                            lastStatusMessage:
                                'Unknown node version. Please upgrade Remnawave Node to the latest version.',
                            lastStatusChange: new Date(),
                            isConnected: false,
                            isConnecting: false,
                        }),
                    );

                    this.logger.error(
                        `Node ${node.uuid} – unknown node version. Please upgrade Remnawave Node to the latest version.`,
                    );
                    if (!versionFailureResult.isOk) {
                        throw new Error(`Failed to save version failure for node ${node.uuid}`);
                    }
                    connectingNodeUuids.delete(node.uuid);
                    throw new Error(`Unknown version for node ${node.uuid}`);
                } else if (semver.lt(xrayStatusResponse.response.nodeVersion, '2.7.0')) {
                    pluginsSupported = false;

                    this.logger.warn(
                        `Node ${node.uuid} running on outdated version of Remnawave Node. Please upgrade to the latest version. Some features may not work properly.`,
                    );
                }

                if (pluginsSupported) {
                    let plugin: {
                        uuid: string;
                        config: Record<string, unknown>;
                        name: string;
                    } | null = null;

                    if (node.activePluginUuid) {
                        const nodePlugin = pluginsMap.get(node.activePluginUuid);

                        if (!nodePlugin) {
                            throw new Error(`Node plugin not found: ${node.activePluginUuid}`);
                        }

                        plugin = {
                            uuid: nodePlugin.uuid,
                            config: nodePlugin.pluginConfig as Record<string, unknown>,
                            name: nodePlugin.name,
                        };
                    }

                    const syncNodePluginsResponse = await this.axios.syncNodePlugins(
                        {
                            plugin,
                        },
                        {
                            address: node.address,
                            port: node.port,
                            proxyUrl: node.proxyUrl,
                        },
                    );

                    if (!syncNodePluginsResponse.isOk) {
                        const pluginFailureResult = await this.commandBus.execute(
                            new UpdateNodeCommand({
                                uuid: node.uuid,
                                isConnecting: false,
                                isConnected: false,
                                lastStatusMessage: `Failed to sync node plugins: ${syncNodePluginsResponse.message}`,
                                lastStatusChange: new Date(),
                            }),
                        );
                        if (!pluginFailureResult.isOk) {
                            throw new Error(`Failed to save plugin failure for node ${node.uuid}`);
                        }
                        connectingNodeUuids.delete(node.uuid);

                        this.logger.error(
                            `Failed to sync node plugins: ${syncNodePluginsResponse.message}`,
                        );
                        throw new Error(`Failed to sync plugins for node ${node.uuid}`);
                    }
                }

                const filteredInboundsHashes = nodeConfig.response.hashesPayload.inbounds.filter(
                    (inbound) => activeNodeInboundsTags.has(inbound.tag),
                );

                const startXrayResponse = await this.axios.startXray(
                    {
                        xrayConfig: {
                            ...nodeConfig.response.config,
                            inbounds: nodeConfig.response.config.inbounds!.filter(
                                (inbound) =>
                                    activeNodeInboundsTags.has(inbound.tag!) ||
                                    this.isUnsecureInbound(inbound.protocol),
                            ),
                        } as unknown as Record<string, unknown>,
                        internals: {
                            hashes: {
                                emptyConfig: nodeConfig.response.hashesPayload.emptyConfig,
                                inbounds: filteredInboundsHashes,
                            },
                            forceRestart: payload.force ?? false,
                            metadata: {
                                uuid: node.uuid,
                                name: node.name,
                                countryCode: node.countryCode,
                                id: Number(node.id),
                                tags: node.tags,
                            },
                            integrations: nodeIntegrations,
                        },
                    },
                    {
                        address: node.address,
                        port: node.port,
                        proxyUrl: node.proxyUrl,
                    },
                );

                switch (startXrayResponse.isOk) {
                    case false:
                        const startFailureResult = await this.commandBus.execute(
                            new UpdateNodeCommand({
                                uuid: node.uuid,
                                lastStatusMessage: startXrayResponse.message ?? null,
                                lastStatusChange: new Date(),
                                isConnected: false,
                                isConnecting: false,
                            }),
                        );

                        if (!startFailureResult.isOk) {
                            throw new Error(`Failed to save start failure for node ${node.uuid}`);
                        }
                        connectingNodeUuids.delete(node.uuid);
                        throw new Error(`Failed to start node ${node.uuid}`);
                    case true:
                        const nodeResponse = startXrayResponse.response;

                        await this.rawCacheService.setMany([
                            {
                                key: CACHE_KEYS.NODE_SYSTEM_STATS(node.uuid),
                                value: nodeResponse.system.stats,
                                ttlSeconds: CACHE_KEYS_TTL.NODE_SYSTEM_STATS,
                            },
                            {
                                key: CACHE_KEYS.NODE_SYSTEM_INFO(node.uuid),
                                value: nodeResponse.system.info,
                            },
                            {
                                key: CACHE_KEYS.NODE_VERSIONS(node.uuid),
                                value:
                                    nodeResponse.nodeInformation.version && nodeResponse.version
                                        ? {
                                              xray: nodeResponse.version,
                                              node: nodeResponse.nodeInformation.version,
                                          }
                                        : null,
                            },
                        ]);

                        const startedResult = await this.commandBus.execute(
                            new UpdateNodeCommand({
                                uuid: node.uuid,
                                isConnected: nodeResponse.isStarted,
                                lastStatusMessage: nodeResponse.error ?? null,
                                lastStatusChange: new Date(),
                                isConnecting: false,
                            }),
                        );

                        if (!startedResult.isOk) {
                            throw new Error(`Failed to save started node ${node.uuid}`);
                        }
                        connectingNodeUuids.delete(node.uuid);
                        if (!nodeResponse.isStarted) {
                            throw new Error(`Node ${node.uuid} did not start`);
                        }

                        return;
                }
            };

            await pMap(
                nodes.filter((node) => activeNodeTags.has(node.uuid)),
                mapper,
                { concurrency: this.CONCURRENCY, stopOnError: false },
            );

            this.logger.log(
                `Started all nodes with profile ${payload.profileUuid} in ${Date.now() - startTime}ms`,
            );
        } catch (error) {
            processError = error;
            this.logger.error(
                `Error handling "${NODES_JOB_NAMES.START_ALL_BY_PROFILE}" job: ${error}`,
            );
            const resetResults = await Promise.allSettled(
                Array.from(connectingNodeUuids, async (uuid) => {
                    const resetResult = await this.commandBus.execute(
                        new UpdateNodeCommand({
                            uuid,
                            isConnecting: false,
                            isConnected: false,
                            lastStatusMessage: 'Failed to start node',
                            lastStatusChange: new Date(),
                        }),
                    );
                    if (!resetResult.isOk) {
                        throw new Error(`Failed to reset connection state for node ${uuid}`);
                    }
                }),
            );
            const resetErrors = resetResults
                .filter((result) => result.status === 'rejected')
                .map((result) => result.reason);
            if (resetErrors.length > 0) {
                processError = new AggregateError(resetErrors, 'Failed to recover node starts', {
                    cause: error,
                });
                throw processError;
            }
            throw error;
        } finally {
            await Promise.allSettled(queues.map(async (queue) => queue.resume())).then(
                (results) => {
                    const errors = results
                        .filter((result) => result.status === 'rejected')
                        .map((result) => result.reason);
                    if (errors.length > 0) {
                        throw new AggregateError(errors, 'Failed to resume node start queues', {
                            cause: processError,
                        });
                    }
                },
            );
        }
    }

    private isUnsecureInbound(protocol: string): boolean {
        return ['dokodemo-door', 'http', 'mixed', 'tun', 'tunnel', 'wireguard'].includes(protocol);
    }

    private async needsOwnConfig(nodeUuid: string): Promise<boolean> {
        const settings = await this.sumiSettings.get();
        return (
            settings.meteredNodes.includes(nodeUuid) ||
            (settings.nodeDns[nodeUuid]?.length ?? 0) > 0
        );
    }
}
