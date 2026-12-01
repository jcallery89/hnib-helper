# Deploying the HNIB Tournament Expert

Two things replace the old "build, upload in File Manager, Flush Cache, Ctrl+F5"
routine:

1. **The app updates itself.** Every build stamps a version into the bundle and
   publishes `version.json`. When the tool opens, it checks that file; if the
   server has a newer build than the page it was served (a stale cache), it
   reloads itself onto the new build. A tab that is already open shows a bar,
   "A new version of the tool is ready", with an **Update now** button.
   Events, results, and flags live in the browser, so updating loses nothing.
   The `.htaccess` files in `dist/` also tell browsers not to cache the page.
2. **GitHub deploys for you.** `.github/workflows/deploy.yml` tests, builds,
   and uploads to SiteGround on every push to `claude/stoic-babbage-toy386`
   (the repo's default branch). You can also run it any time from the
   repository's **Actions** tab: pick "Deploy to SiteGround", then **Run workflow**.

Part 1 works as soon as this build is uploaded once. Part 2 needs the one-time
setup below; until then the workflow still builds and tests but skips the upload.

## One-time setup (about 10 minutes)

### 1. Make an SSH key in SiteGround

Site Tools > **Devs** > **SSH Keys Manager**.

- Under **Create New Key**, enter a name (for example `github-deploy`) and a
  password, then **Create**.
- In the key list, open the key's actions menu:
  - **Private Key**: copy the whole block, including the
    `-----BEGIN ...-----` and `-----END ...-----` lines.
  - **SSH Credentials**: note the **Hostname**, **Username**, and **Port**
    (SiteGround uses 18765).

### 2. Find the folder path

The path is relative to your SiteGround home folder, in the form
`www/YOUR-DOMAIN/public_html/tournament`. In File Manager, the folder the tool
lives in is under your domain's `public_html`. The workflow refuses to upload
into `public_html` itself so it can never overwrite the main site.

### 3. Add the secrets to GitHub

On GitHub: the repository > **Settings** > **Secrets and variables** >
**Actions** > **New repository secret**. Add each of these:

| Name | Value |
| --- | --- |
| `SG_SSH_HOST` | Hostname from SSH Credentials |
| `SG_SSH_USER` | Username from SSH Credentials |
| `SG_SSH_KEY` | The full private key block |
| `SG_SSH_PASSPHRASE` | The password you gave the key in step 1 |
| `SG_DEPLOY_PATH` | For example `www/YOUR-DOMAIN/public_html/tournament` |
| `SG_SSH_PORT` | Optional. Only if your port is not 18765 |

Secrets are encrypted by GitHub and never shown in logs, and the repository
being public does not expose them.

### 4. Test it

Actions tab > **Deploy to SiteGround** > **Run workflow**. A green check means
the site is live; the run summary shows the build that was deployed. If the
upload step fails, the log says which part (key, host, or path) was rejected.

## Day to day

Push (or merge) to `claude/stoic-babbage-toy386`. That is the whole deploy.
Open tabs pick up the new version on their own; no cache flush, no hard refresh.

## Manual fallback

If you ever need to deploy by hand: `npm run build`, then upload the contents
of `dist/` into the tournament folder. Include the hidden `.htaccess` files
(in `dist/` and `dist/assets/`) and `version.json`. No cache flush is needed.
