/**
 * The Models-page card's empty-state text.
 *
 * The bug this file exists for: `credentialsPresent` was hardcoded `true` in
 * the Host route, so the "需要凭据" branch was unreachable and every fresh user
 * was told the gateway had no models. Nothing threw — the card rendered a
 * confident, wrong sentence at the one moment a user needs to be told where to
 * put their AK/SK.
 *
 * The branch is pure, so it is pinned here rather than through a rendered
 * component: the repo's client-side tests cover logic, not markup.
 */

import { describe, it, expect } from 'vitest'
import { catalogStatusText } from '../src/client/ProviderCard.tsx'

const body = (credentialsPresent: boolean, modelIds: string[] = []) => ({
  credentialsPresent,
  models: modelIds.map(id => ({ id, inputModalities: ['text'] })),
})

describe('catalogStatusText', () => {
  it('says it is loading while the route has not answered', () => {
    expect(catalogStatusText(undefined)).toBe('获取中…')
  })

  it('names the credentials fix when the catalog is empty without them', () => {
    // The state every new user starts in. It must name where to go.
    expect(catalogStatusText(body(false))).toBe('需要凭据才能获取（凭据在 设置 → AI Shell 中配置）')
  })

  it('reports an empty catalog when credentials were present', () => {
    expect(catalogStatusText(body(true))).toBe('网关未返回任何模型')
  })

  it('has nothing to say once models exist', () => {
    // The caller renders the list instead; an empty string keeps the two
    // states from being able to disagree.
    expect(catalogStatusText(body(true, ['glm-5.3-flash']))).toBe('')
    expect(catalogStatusText(body(false, ['glm-5.3-flash']))).toBe('')
  })
})
