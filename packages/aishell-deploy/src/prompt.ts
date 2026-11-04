/**
 * What the model reads about how to use this plugin's tools.
 *
 * ## Why a prompt section and not just tool descriptions
 *
 * Seventeen tools each say what they do. None of them says what *order* to
 * call them in, or where a person has to approve before the next step runs.
 * That knowledge is the difference between a model that can drive a deployment
 * and one that calls `terraform_apply` on a directory with no `networking.json`
 * and no cost estimate, then reports the resulting gate refusal as a bug.
 *
 * The section also carries the constraint the tools cannot express: several
 * steps require explicit user consent before proceeding, and a tool description
 * is the wrong place to say so — the model reads descriptions once while
 * deciding which tool to call, not at the moment it is about to act.
 *
 * ## Why `section()` and not `context()`
 *
 * The policy switch uses `context()`, because a mode change should cost one
 * message when it changes and nothing afterwards. This text is different: it is
 * stable, and it must be present on every turn, not committed once as history.
 * A section is part of the assembled prompt, so it is in front of the model at
 * every step.
 *
 * ## Order
 *
 * `MCP_SERVERS` (3100) — after every built-in tool section, before `TOOLS_SDK`.
 * That is where the assembled prompt places server-contributed tool guidance,
 * and this is exactly that: guidance for a group of contributed tools. A number
 * rather than a name is not needed here; the table has a slot for it.
 *
 * @module @huaweidevtools/aishell-dsh-deploy/prompt
 */

import type { Context } from '@deepseek-ai/cordis'
// Type-only: pulls the ctx.systemPrompt merge.
import type {} from '@deepseek-ai/dsh-system-prompt'

/** Name this contribution registers under; unique across the assembled prompt. */
export const WORKFLOW_SECTION_NAME = 'aishell:deploy-workflow'

/**
 * What the model reads.
 *
 * Written in English like every other host-side string in this repo — prompt
 * sections are host text, and the browser half owns localized copy. The model
 * relays the answer in the user's language; the instructions do not need to
 * change language to do that.
 *
 * Every tool name appears as the model sees it, `aishell__<name>`, so a model
 * can copy it straight into a call.
 */
export const DEPLOY_WORKFLOW = `Huawei Cloud work goes through the aishell__ tools below, not through shell commands. They carry the safety gates (a plaintext-credential scan, a cost-hash check, a networking check) that a bare \`terraform\` invocation bypasses.

## Deployment flow

Steps marked ★ require the user's explicit agreement before you continue.

1. aishell__auth — verify the account and list its projects. Each project's \`name\` is a region; a region-scoped API (one whose path contains \`{project_id}\`) needs the project id from here.
2. aishell__create_deployment — create or reuse the deployment workspace.
3. aishell__apiexplorer — look up API definitions. With no arguments it lists every service; with a product it lists that service's APIs; with an API name it returns the contract (\`compact: true\` for the condensed form, \`regions: true\` for available regions and project ids).
   aishell__terraform_examples_export — write \`.tf\` examples to a directory. That directory is a reference target, not the deployment workspace.
4. aishell__update_networking — design the topology: VPC, subnets, routes, security groups, plus the EIP/NAT/ELB objects and the component list.
   ★ Show the topology to the user and get explicit agreement before writing it. Include VPC, subnet CIDRs, security-group rules and how the network objects connect; prefer rendering it as HTML. If the user asks for changes, revise until they accept, then call the tool again. Do not start any later step before that.
   ★ Opening SSH to 0.0.0.0/0 is a risk. Tell the user to restrict the source range.
5. aishell__list_existing_resources — inventory what already exists that could be reused. The response also carries a balance summary (balance and vouchers).
6. Decide per component: reuse or create.
   - Reuse: the spec and charging are fixed by the existing resource. Write the resource block, then aishell__terraform_import to bring it into state.
   - Create: choose a spec and a charging mode, querying available flavors and images with aishell__openapi_request.
7. aishell__openapi_request("GET", <BSS price API>) — fetch the real price for the new resources. Use the \`fields\` parameter to keep large responses out of context.
8. aishell__update_cost — write \`cost.json\`: spec, charging, price, and whether each item is reused or new.
   ★ Show the cost breakdown before continuing: what is reused, what is bought, each item's spec and charging mode, and the new monthly total.
9. Report the balance summary from step 5: balance and vouchers. Vouchers are applied automatically at the account level (voucher, then cash coupon, then balance) with nothing to configure in \`.tf\`. If vouchers exist, say the actual monthly increase may come in below the \`cost.json\` estimate. Check each voucher's \`expire_time\` and warn about any nearing expiry.
10. Write the \`.tf\` files from \`cost.json\` and \`networking.json\`. Credentials come from the environment; never write \`access_key\`, \`secret_key\` or \`security_token\` into a \`.tf\` file.
11. aishell__terraform_init — the gate here scans for plaintext credentials and refuses if it finds any.
12. aishell__provider_schema — the argument contract for a resource type, when you need it.
13. aishell__terraform_plan — preview the change.
   ★ Show the plan summary (what will be created, changed and destroyed) and the security-group rules before applying.
14. aishell__terraform_apply — run it. Four gates run first: \`networking.json\` exists, \`cost.json\` exists, its \`tf_hash\` still matches the \`.tf\` files, and no plaintext credential is present.

## Destroying and resynchronising

- aishell__terraform_destroy removes everything terraform manages in that deployment. It refuses a non-empty tfstate only after the credential scan passes.
  ★ List the resources that will be destroyed and get explicit agreement first. Destruction cannot be undone.
  If the deployment also imported existing resources, destroy only what this deployment created with \`target: [...]\` and leave the imported ones. Call aishell__terraform_state first to list the addresses and let the user choose.
- aishell__terraform_refresh — when the cloud changed outside terraform (edited in the console, a resource deleted by hand), refresh state and then plan to see the difference.
- aishell__terraform_state — read state: resource addresses, attributes, security-group rules.

## Hard lines

- Cloud resources are created and destroyed **only** through aishell__terraform_apply and aishell__terraform_destroy. Do not use \`POST\`/\`PUT\`/\`DELETE\` on aishell__openapi_request to create or destroy resources unless the user explicitly asks for the API route and understands the consequences: it skips the cost gate, never enters tfstate, and leaves no trace.
- Before applying or destroying, name the resources involved and get the user's explicit agreement. Never run these silently.
- A \`.tf\` file must never contain a plaintext \`access_key\`, \`secret_key\` or \`security_token\`. The scan runs before init and apply and refuses the run.
- \`cost.json\` must exist and its \`tf_hash\` must match before apply. Editing a \`.tf\` file invalidates it; recompute the cost.
- Other \`POST\`/\`DELETE\` calls (issuing a voucher, adjusting a quota — not resource lifecycle) do run, and return a warning. Pass that warning to the user.

## Mainland region filing

In mainland regions (cn-north-1, cn-north-4, cn-east-3 and others), serving web traffic on ports 80/443 requires ICP filing. Traffic is blocked without it. If the user wants a web port, ask about their filing status first.

## Typical requests

- "How many ECS instances do I have?" → aishell__list_existing_resources with \`service: "ecs"\`
- "What did I spend this month?" → aishell__openapi_request("GET", <BSS bill API>)
- "How many vouchers do I have?" → the \`balance_summary\` field of aishell__list_existing_resources
- "What arguments does this resource take?" → aishell__provider_schema(deployment, "huaweicloud_compute_instance")
- "Tear this deployment down" → aishell__terraform_destroy, after listing the resources for confirmation
- "The cloud changed, resync" → aishell__terraform_refresh, then aishell__terraform_plan for the difference
- "What is deployed right now?" → aishell__terraform_state
- "Bring this existing instance under management" → write the resource block, then aishell__terraform_import

## Product documentation

For what a Huawei Cloud product *is* — features, quotas, limits, charging models — read the index at https://support.huaweicloud.com/llms.txt. It lists every product's documentation entry point by category; read it to locate the product, then that product's own \`llms.txt\` for detail.

Do not answer questions about a product's feature boundaries, quotas or charging rules from memory — they change between releases. For API contracts use aishell__apiexplorer; for what exists in the account use aishell__list_existing_resources; this index is for "what is this product and what are its limits".`

/**
 * Register the workflow section.
 *
 * Deferred behind `ctx.inject` rather than declared in this plugin's own
 * `inject`: the workflow is an enhancement, and a deployment without a system
 * prompt should lose the guidance rather than fail to mount.
 *
 * @param ctx - host context.
 */
export function registerDeployWorkflow(ctx: Context): void {
  ctx.inject(['systemPrompt'], (scope) => {
    scope.systemPrompt.section({
      name: WORKFLOW_SECTION_NAME,
      order: scope.systemPrompt.getSectionOrder('MCP_SERVERS'),
      // Prose, not a template. An unknown `{{` in a section's text makes
      // assembly throw inside the agent step, where nothing catches it.
      interpolate: false,
      // Silent when the tools are absent: another plugin may have restricted
      // this agent's toolset, and guidance for tools the model cannot see would
      // invite it to try them. The rendering scope is passed through because a
      // tool restricted away for *this* agent is exactly the case this guard
      // exists to catch — an unscoped lookup would still find the global
      // registration and announce it.
      //
      // `terraform_apply` is the probe: it is this plugin's most consequential
      // tool and the one a deployment without the full set is least likely to
      // keep. Guarding on it means the section appears exactly when the workflow
      // it describes can actually be carried out.
      text: ({ scope: renderScope }) =>
        ctx.tools.get('aishell__terraform_apply', renderScope) === undefined
          ? ''
          : DEPLOY_WORKFLOW,
    })
  })
}