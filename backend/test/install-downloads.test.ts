import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const shell = process.env.BOLT_TEST_SHELL || (process.platform === 'win32' ? undefined : 'sh');
const INSTALL_TIMEOUT_MS = 10_000;
const INSTALL_FILES = ['docker-compose.yml', 'Caddyfile', 'install.sh'];
const ENVIRONMENT = 'PANEL_DOMAIN=panel.example.test\nSUBSCRIPTION_DOMAIN=sub.example.test\n';
const HARNESS = `
    id() { printf '%s\\n' 0; }
    docker() {
        printf '%s\\n' "$*" >> "$DOCKER_CALLS"
        case " $* " in
            *' --wait '*) [ "\${FAIL_READINESS:-}" != 1 ] ;;
        esac
    }
    curl() {
        download_name=\${2##*/}
        if [ "$download_name" = "\${FAIL_DOWNLOAD:-}" ]; then
            printf 'partial download' > "$4"
            return 22
        fi
        if [ "$download_name" = "\${EMPTY_DOWNLOAD:-}" ]; then
            : > "$4"
        elif [ "$download_name" = "\${INVALID_DOWNLOAD:-}" ]; then
            printf 'if then\\n' > "$4"
        else
            cp "$INSTALL_SOURCE/$download_name" "$4"
        fi
    }
    if [ "\${ENABLE_SUBSCRIPTION:-}" = 1 ]; then
        set -- --subscription-token test-token
    else
        set --
    fi
    . "$INSTALL_SOURCE/install.sh"
`;

function installation() {
    const root = mkdtempSync(path.resolve('.wip/install-downloads-'));
    const source = path.join(root, 'source');
    const destination = path.join(root, 'destination');
    mkdirSync(source);
    mkdirSync(destination);
    for (const file of INSTALL_FILES) {
        writeFileSync(
            path.join(source, file),
            readFileSync(path.resolve('..', file), 'utf8').replace(/\r\n/g, '\n'),
        );
    }
    writeFileSync(path.join(destination, '.env'), ENVIRONMENT);
    return {
        source,
        destination,
        calls: path.join(root, 'docker-calls'),
        run: (environment: NodeJS.ProcessEnv = {}) => {
            assert.ok(shell);
            const result = spawnSync(
                shell,
                [...(path.basename(shell).startsWith('busybox') ? ['sh'] : []), '-c', HARNESS],
                {
                    env: {
                        ...process.env,
                        BOLT_DIR: destination,
                        INSTALL_SOURCE: source,
                        DOCKER_CALLS: path.join(root, 'docker-calls'),
                        ...environment,
                    },
                    encoding: 'utf8',
                    timeout: INSTALL_TIMEOUT_MS,
                    windowsHide: true,
                },
            );
            assert.ifError(result.error);
            return result;
        },
        clean: () => rmSync(root, { recursive: true, force: true }),
    };
}

for (const file of INSTALL_FILES) {
    test(`installer publishes no files after a failed ${file} download`, { skip: !shell }, () => {
        const fixture = installation();
        try {
            const result = fixture.run({ FAIL_DOWNLOAD: file });
            assert.notEqual(result.status, 0, result.stdout);
            assert.deepEqual(readdirSync(fixture.destination), ['.env']);
            assert.equal(readFileSync(path.join(fixture.destination, '.env'), 'utf8'), ENVIRONMENT);
        } finally {
            fixture.clean();
        }
    });
}

for (const environment of [{ EMPTY_DOWNLOAD: 'Caddyfile' }, { INVALID_DOWNLOAD: 'install.sh' }]) {
    test(
        `installer rejects an invalid download ${JSON.stringify(environment)}`,
        { skip: !shell },
        () => {
            const fixture = installation();
            try {
                const result = fixture.run(environment);
                assert.notEqual(result.status, 0, result.stdout);
                assert.deepEqual(readdirSync(fixture.destination), ['.env']);
            } finally {
                fixture.clean();
            }
        },
    );
}

test(
    'installer preserves existing Compose and Caddy settings on repeated runs',
    { skip: !shell },
    () => {
        const fixture = installation();
        const settings = {
            'docker-compose.yml': 'services: {}\n',
            Caddyfile: 'custom.example {\n}\n',
        };
        try {
            for (const [file, contents] of Object.entries(settings)) {
                writeFileSync(path.join(fixture.destination, file), contents);
            }
            for (const attempt of [1, 2]) {
                const result = fixture.run();
                assert.equal(result.status, 0, `${attempt}: ${result.stderr}`);
                for (const [file, contents] of Object.entries(settings)) {
                    assert.equal(
                        readFileSync(path.join(fixture.destination, file), 'utf8'),
                        contents,
                    );
                }
                assert.equal(
                    readFileSync(path.join(fixture.destination, '.env'), 'utf8'),
                    ENVIRONMENT,
                );
                assert.deepEqual(
                    readdirSync(fixture.destination).sort(),
                    ['.env', ...INSTALL_FILES].sort(),
                );
            }
        } finally {
            fixture.clean();
        }
    },
);

for (const activation of [false, true]) {
    test(
        `installer reports failed readiness during ${activation ? 'activation' : 'installation'}`,
        { skip: !shell },
        () => {
            const fixture = installation();
            try {
                const result = fixture.run({
                    FAIL_READINESS: '1',
                    ENABLE_SUBSCRIPTION: activation ? '1' : '0',
                });
                assert.notEqual(result.status, 0, result.stdout);
                assert.doesNotMatch(result.stdout, /Bolt запущен|Страница подписки запущена/);
            } finally {
                fixture.clean();
            }
        },
    );

    test(
        `installer bounds readiness waiting during ${activation ? 'activation' : 'installation'}`,
        { skip: !shell },
        () => {
            const fixture = installation();
            try {
                const result = fixture.run({
                    BOLT_WAIT_TIMEOUT_SECONDS: '17',
                    ENABLE_SUBSCRIPTION: activation ? '1' : '0',
                });
                assert.equal(result.status, 0, result.stderr);
                assert.match(readFileSync(fixture.calls, 'utf8'), /up -d --wait --wait-timeout 17/);
                assert.match(
                    result.stdout,
                    activation ? /Страница подписки запущена/ : /Bolt запущен/,
                );
            } finally {
                fixture.clean();
            }
        },
    );
}

test('installer rejects invalid readiness timeouts before changing files', { skip: !shell }, () => {
    const fixture = installation();
    try {
        for (const timeout of [
            '0',
            '00',
            '-1',
            '1.5',
            '12suffix',
            ' 12',
            '9999999999999999999999',
        ]) {
            const result = fixture.run({ BOLT_WAIT_TIMEOUT_SECONDS: timeout });
            assert.notEqual(result.status, 0, `${timeout}: ${result.stdout}`);
            assert.deepEqual(readdirSync(fixture.destination), ['.env']);
        }
    } finally {
        fixture.clean();
    }
});

test(
    'installer publishes the complete downloaded set when target files are missing',
    { skip: !shell },
    () => {
        const fixture = installation();
        try {
            const result = fixture.run();
            assert.equal(result.status, 0, result.stderr);
            for (const file of INSTALL_FILES) {
                assert.equal(
                    readFileSync(path.join(fixture.destination, file), 'utf8'),
                    readFileSync(path.join(fixture.source, file), 'utf8'),
                );
            }
            assert.deepEqual(
                readdirSync(fixture.destination).sort(),
                ['.env', ...INSTALL_FILES].sort(),
            );
        } finally {
            fixture.clean();
        }
    },
);
