import type { ToolRegistrar } from "../types.js";
import { z } from "zod";

import { registerDeploymentTools } from "./deployment.js";
import { registerNetworkingTool } from "./networking.js";
import { registerCostTool } from "./cost.js";
import { registerOpenApiTools } from "./openapi.js";
import { registerExamplesTool } from "./examples.js";
import { registerExistingResourcesTool } from "./existing_resources.js";
import { registerProviderSchemaTool } from "./provider_schema.js";
import { registerTerraformTools } from "./terraform.js";

/**
 * Register this plugin's tools on the DSH tool registry.
 *
 * Tool count: 17.
 *
 *   部署目录 2 + 状态文件 2 + 华为云能力 4 + terraform 9 = 17
 *
 * `auth` is not among them: it lives in `aishell-credentials`, which owns the
 * credential lifecycle and the form that collects AK/SK. A verify tool here
 * would mean two tools answering "is this account authenticated", one of them
 * depending on a store it does not own.
 *
 * The six long-running terraform tools (install/init/plan/apply/destroy/
 * refresh) run synchronously. Each call is bounded by the tool's own timeout,
 * not by any progress mechanism.
 */
export function registerAllTools(registrar: ToolRegistrar): void {
  // 部署目录管理 (2)
  registerDeploymentTools(registrar);

  // 状态文件 (2)
  registerNetworkingTool(registrar);
  registerCostTool(registrar);

  // 华为云能力 (4) — `auth` lives in aishell-credentials
  registerOpenApiTools(registrar);
  registerExamplesTool(registrar);
  registerExistingResourcesTool(registrar);
  // provider_schema is grouped with terraform capability in §3.2 but
  // registered here for ordering clarity — it reads local terraform state.

  // Terraform 执行 (8)
  registerProviderSchemaTool(registrar);
  registerTerraformTools(registrar);
}

/**
 * Shared zod string schema for the `deployment` parameter — an absolute or
 * relative path to the deployment workspace directory. Used by every tool
 * that operates on a deployment.
 */
export const deploymentParam = z.string().min(1).describe("部署工作区目录路径（绝对或相对）");

/**
 * Shared zod string schema for `dest` — the reference-data extraction
 * target, distinct from the deployment workspace (§3.2: "distinct from
 * the deployment workspace — this is where reference data is extracted").
 */
export const destParam = z.string().min(1).describe("导出目标目录路径（参考数据，不是 deployment 工作区）");
