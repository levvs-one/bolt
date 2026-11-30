const MAX_EARLY_DATA_SIZE = 0xffff_ffff;
export const WEBSOCKET_EARLY_DATA_HEADER = 'Sec-WebSocket-Protocol';

export function parseWebSocketPath(rawPath: null | string): {
    path: string;
    maxEarlyData?: number;
} {
    const path = rawPath ?? '';
    const queryIndex = path.indexOf('?');
    if (queryIndex === -1) return { path };

    const query = path.slice(queryIndex + 1);
    const earlyData = new URLSearchParams(query).get('ed');
    if (earlyData === null) return { path };

    // Keep unrelated parameters byte-for-byte, including signed and duplicate values.
    const remainingQuery = query
        .split('&')
        .filter((part) => !new URLSearchParams(part).has('ed'))
        .join('&');
    const maxEarlyData = /^\d+$/.test(earlyData) ? Number(earlyData) : NaN;

    return {
        path: path.slice(0, queryIndex) + (remainingQuery ? `?${remainingQuery}` : ''),
        ...(Number.isInteger(maxEarlyData) &&
            maxEarlyData <= MAX_EARLY_DATA_SIZE && { maxEarlyData }),
    };
}
