import { useState } from 'react'
import { createFileRoute, Link } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Crown, RefreshCw, Wand2 } from 'lucide-react'
import { toast } from 'sonner'
import { showRoleOrder, type RoleOrder } from '@/features/staff/role-order'
import { api } from '@/lib/api'
import type { StaffRolesPayload } from '@/lib/types'
import { useMe } from '@/hooks/use-me'
import { Page, Section, EmptyState, RankBadge } from '@/components/app/ui'
import { SaveBar, SeeAlso, useConfirm } from '@/components/app/confirm'
import { RANKS_SEE_ALSO, others } from '@/features/navigation/see-also'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'

export const Route = createFileRoute('/_authenticated/staff-roles')({
  component: StaffRolesPage,
})

function StaffRolesPage() {
  const { me, can } = useMe()
  const manage = can('ranks.manage')
  const myLevel = me?.isOwner ? Infinity : (me?.level ?? 0)
  const qc = useQueryClient()
  const { data, isLoading } = useQuery({ queryKey: ['staff-roles'], queryFn: () => api<StaffRolesPayload>('/staff-roles') })
  // Unsaved choices, by "rankId:guildId"
  const [draft, setDraft] = useState<Record<string, string[]>>({})
  const dirty = Object.keys(draft).length > 0
  const { confirm, dialog } = useConfirm()

  const save = useMutation({
    mutationFn: async () => {
      for (const [cell, roleIds] of Object.entries(draft)) {
        const [rankId, guildId] = cell.split(':')
        await api(`/staff-roles/${rankId}/${guildId}`, { method: 'PUT', body: { roleIds } })
      }
    },
    onSuccess: () => {
      toast.success('Liaisons enregistrées. Les rôles seront synchronisés dans quelques secondes.')
      setDraft({})
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['staff-roles'] })
      qc.invalidateQueries({ queryKey: ['ranks'] })
    },
  })
  const linkByName = useMutation({
    mutationFn: () => api<{ guild: string; rank: string; role: string; status: string; error?: string }[]>('/staff-roles/link-by-name', { method: 'POST' }),
    onSuccess: (results) => {
      const linked = results.filter((r) => r.status === 'linked')
      if (linked.length) toast.success(`${linked.length} liaison(s) : ${linked.map((l) => `${l.rank} → @${l.role} (${l.guild})`).join(', ')}`)
      else toast.info('Aucun rôle du même nom à relier sur les autres serveurs.')
      results.filter((r) => r.status === 'error').forEach((r) => toast.error(`${r.guild} · @${r.role} : ${r.error}`))
      qc.invalidateQueries({ queryKey: ['staff-roles'] })
    },
  })
  const setOrder = useMutation({
    mutationFn: (enabled: boolean) => api('/staff-roles/order', { method: 'PUT', body: { enabled } }),
    onSuccess: (_, enabled) => {
      toast.success(enabled ? 'Le bot range de nouveau les rôles du réseau' : 'Le bot ne déplace plus aucun rôle')
      qc.invalidateQueries({ queryKey: ['staff-roles'] })
    },
  })
  const sync = useMutation({
    mutationFn: () => api<{ changed: number; order: RoleOrder[] }>('/staff-roles/sync', { method: 'POST' }),
    onSuccess: (r) => {
      if (r.changed) toast.success(`${r.changed} membre(s) mis à jour`)
      else if (!r.order.some((o) => o.moved)) toast.success('Tout est déjà à jour')
      showRoleOrder(r.order)
    },
  })

  return (
    <Page
      title='Rôles du staff'
      description='Pour chaque rang, choisis le rôle qui le représente sur chaque serveur. Sur le serveur principal, ce rôle donne le rang ; sur les autres, le bot donne ou retire automatiquement le rôle selon le rang de chacun. Un rôle du staff porté sur le serveur principal est aussi donné automatiquement sur chaque serveur qui a un rôle du même nom (« même nom »), sans rien lier. « Associer par nom » relie chaque rang au rôle du même nom sur les serveurs où il n’a pas encore de rôle.'
      actions={manage && (
        <>
          <Button variant='outline' onClick={() => linkByName.mutate()} disabled={linkByName.isPending}>
            <Wand2 /> Associer par nom
          </Button>
          <Button variant='outline' disabled={sync.isPending} onClick={async () => {
            if (await confirm({
              title: 'Tout resynchroniser ?',
              desc: `Le bot vérifie chaque membre du staff sur ${data?.guilds.length ?? 0} serveur(s) et donne ou retire les rôles liés selon son rang. Ça peut modifier les rôles de nombreux membres.`,
              confirmText: 'Resynchroniser',
            })) sync.mutate()
          }}>
            <RefreshCw className={sync.isPending ? 'animate-spin' : undefined} /> Tout resynchroniser
          </Button>
        </>
      )}
    >
      {isLoading && <Skeleton className='h-64 w-full' />}
      <SeeAlso links={others(RANKS_SEE_ALSO, '/staff-roles')}>Relie chaque rang à un rôle Discord sur chaque serveur.</SeeAlso>
      {data && (
        <label className='flex items-start gap-3 rounded-lg border p-3 text-sm'>
          <Switch checked={data.orderRoles} disabled={!can('ranks.manage') || setOrder.isPending} onCheckedChange={(v) => setOrder.mutate(v)} className='mt-0.5' />
          <span>
            <span className='font-medium'>Le bot range les rôles du réseau</span>
            <span className='block text-xs text-muted-foreground'>
              {data.orderRoles
                ? 'Sur chaque serveur, le bot remonte les rôles du réseau au-dessus des autres, dans l’ordre du serveur principal, et les remet en place s’ils sont déplacés (sauf ceux des rangs « déplaçables librement »).'
                : 'Le bot ne déplace aucun rôle : tu les ranges toi-même sur chaque serveur. Il continue de donner et de retirer les rôles du staff.'}
            </span>
          </span>
        </label>
      )}
      {data && !data.ranks.length && <Section title='Aucun rang'><EmptyState title='Crée d’abord des rangs'>Sur la page <Link to='/ranks' className='text-primary hover:underline'>Rangs</Link>.</EmptyState></Section>}
      {data && data.ranks.length > 0 && (
        <Section title={`${data.ranks.length} rang${data.ranks.length > 1 ? 's' : ''} × ${data.guilds.length} serveur${data.guilds.length > 1 ? 's' : ''}`}>
          <div className='overflow-x-auto'>
            <table className='w-full min-w-[40rem] text-sm'>
              <thead>
                <tr className='border-b text-start'>
                  <th scope='col' className='px-4 py-2 text-start font-medium'>Rang</th>
                  {data.guilds.map((g) => (
                    <th key={g.id} scope='col' className='px-4 py-2 text-start font-medium'>
                      <span className='inline-flex items-center gap-1'>{g.isMain && <Crown className='size-3.5 text-primary' />}{g.name}</span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className='divide-y'>
                {data.ranks.map((rank) => {
                  const editable = manage && rank.level < myLevel
                  return (
                    <tr key={rank.id}>
                      <th scope='row' className='px-4 py-2 text-start font-normal'><RankBadge name={rank.name} color={rank.color} /></th>
                      {data.guilds.map((guild) => {
                        const cell = `${rank.id}:${guild.id}`
                        const selected = draft[cell] ?? guild.links[rank.id] ?? []
                        const changed = cell in draft
                        const names = selected.map((id) => guild.roles.find((r) => r.id === id)?.name ?? '?')
                        // Given automatically: same name as a staff role of the main server
                        const mirrored = (guild.mirrored?.[rank.id] ?? []).filter((id) => !selected.includes(id)).map((id) => guild.roles.find((r) => r.id === id)?.name ?? '?')
                        return (
                          <td key={guild.id} className='px-4 py-2'>
                            <Popover>
                              <PopoverTrigger asChild disabled={!editable}>
                                <Button variant='ghost' size='sm' className={`h-auto max-w-56 justify-start px-2 py-1 text-start whitespace-normal ${changed ? 'ring-1 ring-primary' : ''}`}>
                                  {names.length || mirrored.length ? (
                                    <span>
                                      {names.map((n) => `@${n}`).join(', ')}
                                      {mirrored.length > 0 && <span className='text-muted-foreground'>{names.length ? ', ' : ''}{mirrored.map((n) => `@${n}`).join(', ')} (même nom)</span>}
                                    </span>
                                  ) : <span className='text-muted-foreground'>{editable ? 'Choisir…' : '—'}</span>}
                                </Button>
                              </PopoverTrigger>
                              <PopoverContent className='max-h-72 w-64 overflow-y-auto p-1'>
                                {guild.roles.map((role) => {
                                  const checked = selected.includes(role.id)
                                  return (
                                    <label key={role.id} className='flex items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-accent has-disabled:opacity-50'>
                                      <Checkbox
                                        checked={checked}
                                        disabled={!role.editable || (role.dangerous && !me?.isOwner) || save.isPending}
                                        onCheckedChange={() => setDraft({
                                          ...draft,
                                          [cell]: checked ? selected.filter((id) => id !== role.id) : [...selected, role.id],
                                        })}
                                      />
                                      <span aria-hidden className='size-2 rounded-full' style={{ background: role.color === '#000000' ? 'var(--muted-foreground)' : role.color }} />
                                      <span className='truncate'>{role.name}</span>
                                      {!role.editable && <span className='ms-auto text-xs text-muted-foreground'>trop haut</span>}
                                      {role.editable && role.dangerous && !me?.isOwner && <span className='ms-auto text-xs text-muted-foreground'>chef du réseau</span>}
                                    </label>
                                  )
                                })}
                              </PopoverContent>
                            </Popover>
                          </td>
                        )
                      })}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </Section>
      )}
      {manage && <SaveBar dirty={dirty} saving={save.isPending} onSave={() => save.mutate()} onCancel={() => setDraft({})} message={`${Object.keys(draft).length} liaison(s) modifiée(s), pas encore enregistrée(s).`} />}
      {dialog}
    </Page>
  )
}
