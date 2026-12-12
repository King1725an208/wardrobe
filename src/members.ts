import { useMemo } from 'react'
import { useStore } from './store'
import { DEFAULT_MEMBER_ID } from './types'
import type { Member, OutfitRecord, Settings, WardrobeItem } from './types'

const COLORS = ['#dbe7ff', '#ffdce4', '#d8f3dc', '#fff1c9', '#e9dcff']

export const membersOf = (s: Settings): Member[] =>
  s.members?.length ? s.members : [{ id: DEFAULT_MEMBER_ID, name: '我' }]

export const currentMemberId = (s: Settings): string => {
  const members = membersOf(s)
  return members.some((m) => m.id === s.currentMember) ? s.currentMember! : members[0].id
}

export const ownerOf = (x: { ownerId?: string }): string => x.ownerId ?? DEFAULT_MEMBER_ID
export const isStored = (item: WardrobeItem): boolean => !!item.stored
export const avatarOf = (m: Member): string => m.name.slice(-1)
export const memberColor = (index: number): string => COLORS[index % COLORS.length]

export function useMemberItems(): WardrobeItem[] {
  const items = useStore((s) => s.items)
  const settings = useStore((s) => s.settings)
  const memberId = currentMemberId(settings)
  return useMemo(() => items.filter((item) => ownerOf(item) === memberId), [items, memberId])
}

export function useMemberOutfits(): OutfitRecord[] {
  const outfits = useStore((s) => s.outfits)
  const settings = useStore((s) => s.settings)
  const memberId = currentMemberId(settings)
  return useMemo(() => outfits.filter((outfit) => ownerOf(outfit) === memberId), [outfits, memberId])
}
