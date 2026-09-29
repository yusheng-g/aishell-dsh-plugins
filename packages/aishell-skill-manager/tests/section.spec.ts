import { describe, expect, it } from 'vitest'
import { filterSkills } from '../src/client/AishellSkillManagerSection.tsx'
import type { AishellSkillSummary } from '../src/types.ts'

/** One summary row for the filter tests. */
function summary(name: string, description: string, installed: boolean): AishellSkillSummary {
  return { name, description, installed, upgradeable: false }
}

const rows: readonly AishellSkillSummary[] = [
  summary('ecs-reboot', 'Reboot an ECS instance.', true),
  summary('obs-upload', 'Upload objects to OBS.', false),
  summary('vpc-query', 'Query VPC subnets.', false),
]

describe('filterSkills', () => {
  it('returns every row without a filter', () => {
    expect(filterSkills(rows, '', false)).toEqual(rows)
  })

  it('keeps only installed rows under the installed-only toggle', () => {
    expect(filterSkills(rows, '', true)).toEqual([rows[0]])
  })

  it('matches names case-insensitively', () => {
    expect(filterSkills(rows, '  ECS ', false)).toEqual([rows[0]])
  })

  it('matches descriptions case-insensitively', () => {
    expect(filterSkills(rows, 'obs', false)).toEqual([rows[1]])
  })

  it('combines the toggle with the search', () => {
    expect(filterSkills(rows, 'obs', true)).toEqual([])
  })

  it('returns nothing when no row matches', () => {
    expect(filterSkills(rows, 'rds', false)).toEqual([])
  })
})
