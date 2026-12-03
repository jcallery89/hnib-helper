<?php
// HNIB Tournament Expert - shared event store.
//
// Lets every browser that knows the store passphrase see the same events
// (schedule, results, rosters, and the registration details imported for the
// recruiting guide), instead of each browser keeping its own copy.
//
// Privacy: event data includes player and parent contact details, so it is
// kept OUTSIDE the website (next to public_html, in hnib-tournament-data/),
// where no URL can reach it, and every request needs the passphrase. Only a
// SHA-256 hash of the passphrase is stored on the server; the deploy workflow
// writes it from the HNIB_STORE_KEY GitHub secret.
//
// Requests (all need the X-HNIB-Key header):
//   GET  ?action=ping                 -> {"ok":true}
//   GET  ?action=list                 -> {"events":[{id,name,year,rev,updatedAt,deleted?}]}
//   GET  ?action=get&id=ID            -> {"rev":N,"data":{...dataset...}}
//   POST ?action=put&id=ID&base=N     body: dataset JSON -> {"rev":N+1}
//   POST ?action=delete&id=ID&base=N  -> {"rev":N+1}
// A put or delete whose base is older than the stored revision is refused
// with 409 and the current revision, so a stale browser never overwrites
// newer work from another machine.

declare(strict_types=1);

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store, max-age=0');
header('X-Content-Type-Options: nosniff');

const MAX_BYTES = 12 * 1024 * 1024;

function reply(int $code, array $body): void
{
    http_response_code($code);
    echo json_encode($body);
    exit;
}

/** The folder beside the website's public_html, or null if not under one. */
function store_dir(): ?string
{
    $d = __DIR__;
    while (true) {
        if (basename($d) === 'public_html') {
            return dirname($d) . '/hnib-tournament-data';
        }
        $parent = dirname($d);
        if ($parent === $d) {
            return null;
        }
        $d = $parent;
    }
}

$dir = store_dir();
if ($dir === null) {
    reply(500, ['error' => 'The store must run inside a public_html folder.']);
}
$hashFile = $dir . '/store-key.sha256';
if (!is_file($hashFile)) {
    reply(503, ['error' => 'The shared store is not set up yet. Add the HNIB_STORE_KEY secret in GitHub, then redeploy.']);
}
$want = strtolower(trim((string) file_get_contents($hashFile)));
$key = isset($_SERVER['HTTP_X_HNIB_KEY']) ? (string) $_SERVER['HTTP_X_HNIB_KEY'] : '';
if ($key === '' || strlen($want) !== 64 || !hash_equals($want, hash('sha256', $key))) {
    usleep(800000); // slow down guessing
    reply(401, ['error' => 'Wrong passphrase.']);
}

$eventsDir = $dir . '/events';
if (!is_dir($eventsDir) && !mkdir($eventsDir, 0700, true) && !is_dir($eventsDir)) {
    reply(500, ['error' => 'Could not create the store folder.']);
}

$action = isset($_GET['action']) ? (string) $_GET['action'] : '';
$id = isset($_GET['id']) ? (string) $_GET['id'] : '';
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

function need_id(string $id): void
{
    if (!preg_match('/^[A-Za-z0-9-]{1,80}$/', $id)) {
        reply(400, ['error' => 'Invalid event id.']);
    }
}

function read_meta(string $eventsDir, string $id): ?array
{
    $f = "$eventsDir/$id.meta.json";
    if (!is_file($f)) {
        return null;
    }
    $m = json_decode((string) file_get_contents($f), true);
    return is_array($m) ? $m : null;
}

/** Write a file atomically (temp file + rename) with owner-only permissions. */
function write_file(string $path, string $content): void
{
    $tmp = $path . '.tmp' . bin2hex(random_bytes(4));
    if (file_put_contents($tmp, $content, LOCK_EX) === false) {
        reply(500, ['error' => 'Could not save.']);
    }
    @chmod($tmp, 0600);
    if (!rename($tmp, $path)) {
        @unlink($tmp);
        reply(500, ['error' => 'Could not save.']);
    }
}

/** Serialize writes so two browsers cannot both claim the same revision. */
function with_lock(string $dir, callable $fn): void
{
    $h = fopen("$dir/.lock", 'c');
    if ($h === false || !flock($h, LOCK_EX)) {
        reply(500, ['error' => 'Could not lock the store.']);
    }
    try {
        $fn();
    } finally {
        flock($h, LOCK_UN);
        fclose($h);
    }
}

switch ($action) {
    case 'ping':
        reply(200, ['ok' => true]);

    case 'list':
        $out = [];
        foreach (glob("$eventsDir/*.meta.json") ?: [] as $f) {
            $m = json_decode((string) file_get_contents($f), true);
            if (is_array($m) && isset($m['id'])) {
                $out[] = $m;
            }
        }
        reply(200, ['events' => $out]);

    case 'get':
        need_id($id);
        $meta = read_meta($eventsDir, $id);
        $file = "$eventsDir/$id.json";
        if ($meta === null || !empty($meta['deleted']) || !is_file($file)) {
            reply(404, ['error' => 'No such event.']);
        }
        http_response_code(200);
        echo '{"rev":' . (int) $meta['rev'] . ',"data":' . file_get_contents($file) . '}';
        exit;

    case 'put':
    case 'delete':
        if ($method !== 'POST') {
            reply(405, ['error' => 'Use POST.']);
        }
        need_id($id);
        $base = isset($_GET['base']) ? (int) $_GET['base'] : 0;
        $body = '';
        $data = null;
        if ($action === 'put') {
            $body = (string) file_get_contents('php://input');
            if ($body === '' || strlen($body) > MAX_BYTES) {
                reply(413, ['error' => 'Event data is empty or too large.']);
            }
            $data = json_decode($body, true);
            if (!is_array($data) || ($data['event']['id'] ?? null) !== $id) {
                reply(400, ['error' => 'Body is not this event.']);
            }
        }
        with_lock($dir, function () use ($eventsDir, $id, $base, $action, $body, $data) {
            $meta = read_meta($eventsDir, $id);
            $rev = $meta ? (int) $meta['rev'] : 0;
            if ($base < $rev) {
                reply(409, ['error' => 'Changed on another machine.', 'rev' => $rev, 'deleted' => !empty($meta['deleted'])]);
            }
            $next = $rev + 1;
            if ($action === 'put') {
                write_file("$eventsDir/$id.json", $body);
                $newMeta = [
                    'id' => $id,
                    'name' => (string) ($data['event']['name'] ?? $id),
                    'year' => (int) ($data['event']['year'] ?? 0),
                    'rev' => $next,
                    'updatedAt' => gmdate('c'),
                ];
            } else {
                @unlink("$eventsDir/$id.json");
                // Keep a marker so other browsers delete their copy too.
                $newMeta = ['id' => $id, 'name' => $meta['name'] ?? $id, 'year' => $meta['year'] ?? 0,
                    'rev' => $next, 'updatedAt' => gmdate('c'), 'deleted' => true];
            }
            write_file("$eventsDir/$id.meta.json", json_encode($newMeta));
            reply(200, ['rev' => $next]);
        });
        break;

    default:
        reply(400, ['error' => 'Unknown action.']);
}
