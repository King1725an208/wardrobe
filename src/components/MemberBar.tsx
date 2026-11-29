import { useState, type ReactNode } from 'react'
import { useStore } from '../store'
import { avatarOf, currentMemberId, memberColor, membersOf, ownerOf } from '../members'

export default function MemberBar({
  title,
  detail,
  actions,
}: {
  title: string
  detail: string
  actions?: ReactNode
}) {
  const { items, settings, saveSettings } = useStore()
  const [open, setOpen] = useState(false)
  const members = membersOf(settings)
  const activeId = currentMemberId(settings)
  const active = members.find((m) => m.id === activeId) ?? members[0]

  const addMember = () => {
    const name = window.prompt('成员名字')?.trim()
    if (!name) return
    const member = { id: crypto.randomUUID().slice(0, 8), name }
    void saveSettings({ members: [...members, member], currentMember: activeId })
  }

  return (
    <>
      <div className="h1-row">
        <div className="member-heading">
          <span className="member-avatar" style={{ backgroundColor: memberColor(members.indexOf(active)) }}>
            {avatarOf(active)}
          </span>
          <h1>{title} <span className="muted">{detail}</span></h1>
        </div>
        <div className="member-bar-right">
          <button type="button" className="member-switch muted" onClick={() => setOpen(true)}>切换 ›</button>
          {actions}
        </div>
      </div>
      {open && (
        <div className="modal-mask" onClick={() => setOpen(false)}>
          <div className="member-sheet" onClick={(e) => e.stopPropagation()}>
            {members.map((member, index) => {
              const count = items.filter((item) => ownerOf(item) === member.id).length
              const current = member.id === activeId
              return (
                <button
                  key={member.id}
                  type="button"
                  className={`member-option ${current ? 'current' : ''}`}
                  data-member-id={member.id}
                  onClick={() => {
                    void saveSettings({ currentMember: member.id })
                    setOpen(false)
                  }}
                >
                  <span className="member-avatar large" style={{ backgroundColor: memberColor(index) }}>
                    {avatarOf(member)}
                  </span>
                  <b className="member-option-name">{member.name}</b>
                  <span className="muted">{count} 件</span>
                  {current && <span className="member-check">✓</span>}
                </button>
              )
            })}
            <button type="button" className="member-add-card" onClick={addMember}>＋ 加一个成员</button>
          </div>
        </div>
      )}
    </>
  )
}
