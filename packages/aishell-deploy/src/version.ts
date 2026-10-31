/**
 * The version recorded in a deployment's `.deployment.json`.
 *
 * A deployment snapshot names the code that wrote it, so an old workspace can
 * be traced to the path that produced it. This plugin's version is the honest
 * value: there is no separate build to name.
 *
 * @module @huaweidevtools/aishell-dsh-deploy/version
 */

/**
 * What a snapshot records as `server_version`.
 *
 * The field name is fixed by `.deployment.json`'s published shape — workspaces
 * written by earlier releases carry it — so it is kept even though there is no
 * server.
 */
export const SERVER_VERSION = 'aishell-deploy 0.1.0'