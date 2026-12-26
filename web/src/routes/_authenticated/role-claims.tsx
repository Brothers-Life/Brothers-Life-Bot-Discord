import { useEffect, useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowDown, ArrowUp, BadgeCheck, Check, Copy, Plus, Save, Send, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api'
import type { Channel, Role } from '@/lib/types'
import { dateTime } from '@/lib/format'
import { useMe } from '@/hooks/use-me'
import { Page, Section, EmptyState, GuildIcon, Notice, Pill, UserAvatar } from '@/components/app/ui'
import { ChannelSelect, RolesPicker } from '@/components/app/pickers'
import { ColorPicker } from '@/components/app/color-picker'
import { EmojiField } from '@/components/app/emoji-picker'
import { MarkdownTextarea } from '@/components/app/markdown-toolbar'
import { SaveBar, SeeAlso, useConfirm, useDiscardGuard } from '@/components/app/confirm'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'

// Selects fill their column and cut a long channel or role name instead of widening the page
const FILL = 'min-w-0 [&>[data-slot=select-trigger]]:w-full [&>[data-slot=select-trigger]]:min-w-0 [&_[data-slot=select-value]]:!block [&_[data-slot=select-value]]:min-w-0 [&_[data-slot=select-value]]:truncate'

export const Route = createFileRoute('/_authenticated/role-claims')({
  component: RoleClaimsPage,
})

type Question = { label: string; long: boolean; required: boolean }
type Entry = {
  roleId: string; label: string; description: string; emoji: string | null; mode: 'free' | 'review'
  removable: boolean; days: number; requiredRoleIds: string[]; questions: Question[]
}
type Config = {
  title: string; description: string; color: string; imageUrl: string | null; display: 'menu' | 'buttons'; listRoles: boolean
  maxRoles: number; minMemberDays: number; cooldownHours: number; blockedRoleIds: string[]
  review: { guildId: string; channelId: string } | null; reviewerRoleIds: string[]; pingReviewers: boolean; entries: Entry[]
}
type Panel = { id: number; guildId: string; name: string; enabled: boolean; channelId: string | null; messageId: string | null; error: string | null; updatedAt: number; config: Config }
type Draft = { id?: number; name: string; enabled: boolean; channelId: string | null; config: Config }
type GuildData = { id: string; name: string; isMain: boolean; channels: Channel[]; roles: Role[]; pending: number }
type Status = 'pending' | 'approved' | 'rejected' | 'cancelled'
type Named = { name: string; avatar: string | null } | null
type Claim = {
  id: number; guildId: string; userId: string; roleName: string; days: number; answers: { question: string; answer: string }[]; status: Status
  reason: string | null; reviewedAt: number | null; createdAt: number; user: Named; reviewer: Named
}

const STATUS: Record<Status, { label: string; tone: 'warning' | 'success' | 'danger' | 'neutral' }> = {
  pending: { label: 'En attente', tone: 'warning' },
  approved: { label: 'Acceptée', tone: 'success' },
  rejected: { label: 'Refusée', tone: 'danger' },
  cancelled: { label: 'Annulée', tone: 'neutral' },
}

const DEFAULT_QUESTION: Question = { label: 'Pourquoi demandes-tu ce rôle ?', long: true, required: true }
const NEW_ENTRY = (): Entry => ({ roleId: '', label: '', description: '', emoji: null, mode: 'free', removable: true, days: 0, requiredRoleIds: [], questions: [] })
const NEW_PANEL = (): Draft => ({
  name: 'Rôles à réclamer', enabled: true, channelId: null,
  config: {
    title: 'Choisis tes rôles', description: '', color: '#ff9628', imageUrl: null, display: 'menu', listRoles: true, maxRoles: 0, minMemberDays: 0, cooldownHours: 24,
    blockedRoleIds: [], review: null, reviewerRoleIds: [], pingReviewers: false, entries: [NEW_ENTRY()],
  },
})

function RoleClaimsPage() {
  const { data, isLoading } = useQuery({ queryKey: ['role-claims'], queryFn: () => api<{ guilds: GuildData[] }>('/role-claims'), refetchInterval: 60_000 })
  const [selected, setSelected] = useState<string | null>(null)
  const [dirty, setDirty] = useState(false)
  const { guard, dialog } = useDiscardGuard(dirty)
  const guild = data?.guilds.find((g) => g.id === selected) ?? data?.guilds.find((g) => g.isMain) ?? data?.guilds[0]
  return (
    <Page title='Rôles à réclamer' description='Un message par serveur où les membres prennent leurs rôles, tout de suite ou après l’accord du staff.'>
      <SeeAlso links={[{ to: '/fivem-players', label: 'Données FiveM', hint: 'onglet Rôles Discord : patrons, chefs de groupe et métiers, donnés tout seuls' }, { to: '/onboarding', label: 'Bienvenue et arrivées', hint: 'rôles donnés à l’arrivée' }]}>Ici, le membre choisit lui-même.</SeeAlso>
      {isLoading && <Skeleton className='h-96 w-full' />}
      {data && !guild && <EmptyState title='Aucun serveur' icon={BadgeCheck}>Le bot n’est présent sur aucun serveur actif du réseau.</EmptyState>}
      {data && guild && (
        <div className='grid grid-cols-[minmax(0,1fr)] gap-6'>
          {data.guilds.length > 1 && (
            <nav aria-label='Serveurs' className='flex gap-2 overflow-x-auto pb-1'>
              {data.guilds.map((g) => (
                <button key={g.id} type='button' onClick={() => { if (g.id !== guild.id) void guard(() => { setDirty(false); setSelected(g.id) }) }} aria-current={g.id === guild.id ? 'page' : undefined} className='flex shrink-0 items-center gap-2 rounded-full border px-3 py-1.5 text-sm transition-colors hover:bg-accent aria-[current=page]:border-primary aria-[current=page]:bg-primary/10'>
                  <GuildIcon name={g.name} className='size-5' />{g.name}
                  {g.pending > 0 && <Pill tone='warning'>{g.pending}</Pill>}
                </button>
              ))}
            </nav>
          )}
          <Tabs key={guild.id} defaultValue='panels'>
            <TabsList className='h-auto flex-wrap [&>button]:h-8 [&>button]:flex-none'>
              <TabsTrigger value='panels'>Panneaux</TabsTrigger>
              <TabsTrigger value='requests'>Demandes{guild.pending ? ` (${guild.pending})` : ''}</TabsTrigger>
            </TabsList>
            <TabsContent value='panels' forceMount className='mt-4 data-[state=inactive]:hidden'><Panels guild={guild} guilds={data.guilds} dirty={dirty} onDirty={setDirty} /></TabsContent>
            <TabsContent value='requests' className='mt-4'><Requests guild={guild} /></TabsContent>
          </Tabs>
        </div>
      )}
      {dialog}
    </Page>
  )
}

// --- Panels -----------------------------------------------------------------------------------

function Panels({ guild, guilds, dirty, onDirty }: { guild: GuildData; guilds: GuildData[]; dirty: boolean; onDirty: (dirty: boolean) => void }) {
  const { can } = useMe()
  const manage = can('roleclaims.manage')
  const { data } = useQuery({ queryKey: ['role-claims', 'panels', guild.id], queryFn: () => api<{ panels: Panel[] }>(`/role-claims/${guild.id}/panels`) })
  const [open, setOpen] = useState<number | 'new' | null>(null)
  const { guard, dialog } = useDiscardGuard(dirty)
  if (!data) return <Skeleton className='h-72 w-full' />
  const current = typeof open === 'number' ? data.panels.find((p) => p.id === open) : undefined
  const select = (id: number | 'new') => { if (id !== open) void guard(() => { onDirty(false); setOpen(id) }) }
  const channelName = (id: string | null) => guild.channels.find((c) => c.id === id)?.name ?? 'salon supprimé'
  return (
    <div className='grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[18rem_minmax(0,1fr)] lg:items-start'>
      <Section title='Panneaux' actions={manage && <Button size='sm' onClick={() => select('new')}><Plus /> Nouveau</Button>}>
        {!data.panels.length ? <EmptyState title='Aucun panneau' icon={BadgeCheck}>Crée un message où les membres de {guild.name} choisissent leurs rôles.</EmptyState> : (
          <ul className='divide-y'>
            {data.panels.map((p) => (
              <li key={p.id}>
                <button type='button' onClick={() => select(p.id)} aria-current={open === p.id ? 'page' : undefined} className='grid w-full gap-1 px-4 py-2.5 text-start transition-colors hover:bg-accent/40 aria-[current=page]:bg-primary/10'>
                  <span className='flex items-center gap-2 font-medium'><span className='truncate'>{p.name}</span>{p.error ? <Pill tone='danger'>Erreur</Pill> : p.enabled ? <Pill tone='success'>En ligne</Pill> : <Pill>Hors ligne</Pill>}</span>
                  <span className='truncate text-xs text-muted-foreground'>{p.config.entries.length} rôle{p.config.entries.length > 1 ? 's' : ''}{p.channelId ? ` · #${channelName(p.channelId)}` : ''}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Section>
      {open === null || (typeof open === 'number' && !current)
        ? <EmptyState title='Choisis un panneau ou crées-en un' icon={BadgeCheck} />
        : <Editor key={`${open}-${current?.updatedAt ?? 0}`} panel={current} guild={guild} guilds={guilds} manage={manage} onDirty={onDirty} onOpen={(id) => { onDirty(false); setOpen(id) }} />}
      {dialog}
    </div>
  )
}

function Editor({ panel, guild, guilds, manage, onDirty, onOpen }: { panel?: Panel; guild: GuildData; guilds: GuildData[]; manage: boolean; onDirty: (dirty: boolean) => void; onOpen: (id: number | null) => void }) {
  const qc = useQueryClient()
  const [base] = useState<Draft>(() => (panel ? { id: panel.id, name: panel.name, enabled: panel.enabled, channelId: panel.channelId, config: panel.config } : NEW_PANEL()))
  const [d, setD] = useState(base)
  const [copying, setCopying] = useState(false)
  const { confirm, dialog } = useConfirm()
  const c = d.config
  const set = (patch: Partial<Config>) => setD((prev) => ({ ...prev, config: { ...prev.config, ...patch } }))
  const setEntry = (i: number, patch: Partial<Entry>) => set({ entries: c.entries.map((e, k) => (k === i ? { ...e, ...patch } : e)) })
  const move = (i: number, by: number) => { const entries = [...c.entries]; [entries[i], entries[i + by]] = [entries[i + by], entries[i]]; set({ entries }) }
  const dirty = JSON.stringify(d) !== JSON.stringify(base)
  useEffect(() => { onDirty(dirty) }, [dirty, onDirty])

  const refresh = () => qc.invalidateQueries({ queryKey: ['role-claims'] })
  const saved = (p: Panel, message: string) => { if (p.error) toast.error(p.error); else toast.success(message); refresh(); onOpen(p.id) }
  const save = useMutation({ mutationFn: () => api<Panel>(`/role-claims/${guild.id}/panels`, { method: 'PUT', body: d }), onSuccess: (p) => saved(p, p.enabled ? 'Enregistré et à jour sur Discord' : 'Enregistré, hors ligne') })
  const repost = useMutation({ mutationFn: () => api<Panel>(`/role-claims/panels/${panel!.id}/repost`, { method: 'POST' }), onSuccess: (p) => saved(p, 'Message reposté en bas du salon') })
  const remove = useMutation({ mutationFn: () => api(`/role-claims/panels/${panel!.id}`, { method: 'DELETE' }), onSuccess: () => { toast.success('Panneau supprimé'); refresh(); onOpen(null) } })

  // Never offered: above the bot, or carrying staff permissions (the bot refuses them too)
  const givable = guild.roles.filter((r) => r.editable && !r.dangerous)
  const reviewGuild = guilds.find((g) => g.id === (c.review?.guildId ?? guild.id)) ?? guild
  const [reviewGuildId, setReviewGuildId] = useState(reviewGuild.id)
  const reviewers = guilds.find((g) => g.id === reviewGuildId) ?? guild
  const hasReview = c.entries.some((e) => e.mode === 'review')
  const incomplete = !d.name.trim() || c.entries.some((e) => !e.roleId) || (d.enabled && (!d.channelId || !c.entries.length))
  const number = (id: string, label: string, value: number, max: number, onChange: (n: number) => void, hint: string) => (
    <div className='grid content-start gap-1.5'>
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} type='number' min={0} max={max} value={value} disabled={!manage} onChange={(e) => onChange(Math.max(0, Math.min(max, Number(e.target.value) || 0)))} />
      <p className='text-xs text-muted-foreground'>{hint}</p>
    </div>
  )

  return (
    <div className='grid grid-cols-[minmax(0,1fr)] gap-6'>
      {panel?.error && <Notice tone='danger' title='Le message n’est pas sur Discord'>{panel.error}</Notice>}
      <Section title={panel ? 'Message' : 'Nouveau panneau'} actions={manage && panel && (
        <div className='flex flex-wrap gap-2'>
          {panel.enabled && <Button size='sm' variant='outline' disabled={dirty} loading={repost.isPending} onClick={() => repost.mutate()}><Send /> Reposter</Button>}
          {guilds.length > 1 && <Button size='sm' variant='outline' disabled={dirty} onClick={() => setCopying(true)}><Copy /> Copier vers un serveur</Button>}
          <Button size='sm' variant='danger-ghost' aria-label='Supprimer le panneau' loading={remove.isPending} onClick={async () => {
            if (await confirm({ title: `Supprimer « ${panel.name} » ?`, desc: 'Le message est retiré de Discord et les demandes en attente sont annulées. Les rôles déjà donnés restent aux membres.', confirmText: 'Supprimer', destructive: true })) remove.mutate()
          }}><Trash2 /></Button>
        </div>
      )}>
        <div className='grid gap-5 p-4'>
          <label className='flex items-center gap-2 text-sm'><Switch checked={d.enabled} disabled={!manage} onCheckedChange={(enabled) => setD({ ...d, enabled })} /> En ligne sur Discord</label>
          <div className='grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2'>
            <div className='grid gap-1.5'><Label htmlFor='rp-name'>Nom (dans le panel)</Label><Input id='rp-name' maxLength={60} value={d.name} disabled={!manage} onChange={(e) => setD({ ...d, name: e.target.value })} /></div>
            <div className={`grid gap-1.5 ${FILL}`}><Label>Salon</Label><ChannelSelect channels={guild.channels} value={d.channelId} disabled={!manage} onChange={(channelId) => setD({ ...d, channelId })} label='Salon du panneau' noneLabel='Choisir un salon' /></div>
            <div className='grid gap-1.5'><Label htmlFor='rp-title'>Titre</Label><Input id='rp-title' maxLength={256} value={c.title} disabled={!manage} onChange={(e) => set({ title: e.target.value })} /></div>
            <div className='grid gap-1.5'><Label>Présentation des rôles</Label>
              <Select value={c.display} disabled={!manage} onValueChange={(v) => set({ display: v as Config['display'] })}>
                <SelectTrigger aria-label='Présentation des rôles'><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value='menu'>Menu déroulant</SelectItem><SelectItem value='buttons'>Un bouton par rôle</SelectItem></SelectContent>
              </Select>
            </div>
          </div>
          <div className='grid gap-1.5'><Label htmlFor='rp-text'>Texte</Label><MarkdownTextarea id='rp-text' rows={3} maxLength={2000} value={c.description} disabled={!manage} onChange={(e) => set({ description: e.target.value })} /></div>
          <div className='grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-[auto_minmax(0,1fr)]'>
            <div className='grid gap-1.5'><Label>Couleur</Label><ColorPicker value={c.color} disabled={!manage} onChange={(color) => set({ color })} /></div>
            <div className='grid gap-1.5'><Label htmlFor='rp-image'>Image (adresse https, facultatif)</Label><Input id='rp-image' value={c.imageUrl ?? ''} disabled={!manage} placeholder='https://…' onChange={(e) => set({ imageUrl: e.target.value || null })} /></div>
          </div>
          <label className='flex items-center gap-2 text-sm'><Switch checked={c.listRoles} disabled={!manage} onCheckedChange={(listRoles) => set({ listRoles })} /> Lister les rôles dans le message</label>
        </div>
      </Section>

      <Section title={`Rôles (${c.entries.length}/25)`} description='Les rôles avec des permissions de staff, liés à un rang ou au-dessus du bot ne peuvent pas être proposés.' actions={manage && c.entries.length < 25 && <Button size='sm' variant='outline' onClick={() => set({ entries: [...c.entries, NEW_ENTRY()] })}><Plus /> Rôle</Button>}>
        {!c.entries.length ? <EmptyState title='Aucun rôle' icon={BadgeCheck} /> : (
          <ul className='divide-y'>
            {c.entries.map((e, i) => {
              const role = guild.roles.find((r) => r.id === e.roleId)
              const options = givable.filter((r) => r.id === e.roleId || !c.entries.some((x) => x.roleId === r.id))
              return (
                <li key={i} className='grid grid-cols-[minmax(0,1fr)] gap-4 p-4'>
                  <div className='flex flex-wrap items-end gap-2'>
                    <EmojiField value={e.emoji} label='Émoji du rôle' placeholder='🎭' disabled={!manage} onChange={(v) => setEntry(i, { emoji: v || null })} />
                    <div className={`grid flex-1 basis-40 gap-1.5 ${FILL}`}>
                      <Label>Rôle</Label>
                      <Select value={e.roleId || undefined} disabled={!manage} onValueChange={(roleId) => setEntry(i, { roleId })}>
                        <SelectTrigger aria-label='Rôle proposé' className='w-full'><SelectValue placeholder='Choisir un rôle' /></SelectTrigger>
                        <SelectContent>
                          {e.roleId && !options.some((r) => r.id === e.roleId) && <SelectItem value={e.roleId}>{role ? `@${role.name} (non proposable)` : 'rôle supprimé'}</SelectItem>}
                          {options.map((r) => <SelectItem key={r.id} value={r.id}><span className='size-2 rounded-full' style={{ background: r.color === '#000000' ? 'var(--muted-foreground)' : r.color }} aria-hidden />@{r.name}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className='grid min-w-48 flex-1 gap-1.5'>
                      <Label>Comment l’obtenir</Label>
                      <Select value={e.mode} disabled={!manage} onValueChange={(v) => setEntry(i, v === 'review' ? { mode: 'review', removable: false, questions: e.questions.length ? e.questions : [DEFAULT_QUESTION] } : { mode: 'free', removable: true })}>
                        <SelectTrigger aria-label='Comment obtenir ce rôle' className='w-full'><SelectValue /></SelectTrigger>
                        <SelectContent><SelectItem value='free'>Donné tout de suite</SelectItem><SelectItem value='review'>Après accord du staff</SelectItem></SelectContent>
                      </Select>
                    </div>
                    {manage && (
                      <div className='flex gap-1'>
                        <Button size='icon' variant='ghost' aria-label='Monter' disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp /></Button>
                        <Button size='icon' variant='ghost' aria-label='Descendre' disabled={i === c.entries.length - 1} onClick={() => move(i, 1)}><ArrowDown /></Button>
                        <Button size='icon' variant='danger-ghost' aria-label='Retirer ce rôle du panneau' onClick={() => set({ entries: c.entries.filter((_, k) => k !== i) })}><X /></Button>
                      </div>
                    )}
                  </div>
                  <div className='grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2'>
                    <div className='grid gap-1.5'><Label htmlFor={`re-label-${i}`}>Nom affiché</Label><Input id={`re-label-${i}`} maxLength={80} value={e.label} disabled={!manage} placeholder={role?.name ?? 'Nom du rôle'} onChange={(x) => setEntry(i, { label: x.target.value })} /></div>
                    <div className='grid gap-1.5'><Label htmlFor={`re-desc-${i}`}>Description</Label><Input id={`re-desc-${i}`} maxLength={100} value={e.description} disabled={!manage} placeholder='Pour être prévenu des événements' onChange={(x) => setEntry(i, { description: x.target.value })} /></div>
                    <div className='grid gap-1.5'><Label>Réservé à ceux qui ont un de ces rôles</Label><RolesPicker roles={guild.roles} value={e.requiredRoleIds} disabled={!manage} onChange={(requiredRoleIds) => setEntry(i, { requiredRoleIds })} label='Rôles requis' placeholder='Tout le monde' /></div>
                    <div className='grid gap-1.5'><Label htmlFor={`re-days-${i}`}>Durée en jours (0 = pour toujours)</Label><Input id={`re-days-${i}`} type='number' min={0} max={365} value={e.days} disabled={!manage} onChange={(x) => setEntry(i, { days: Math.max(0, Math.min(365, Number(x.target.value) || 0)) })} /></div>
                  </div>
                  <label className='flex items-center gap-2 text-sm'><Switch checked={e.removable} disabled={!manage} onCheckedChange={(removable) => setEntry(i, { removable })} /> Le membre peut le retirer lui-même</label>
                  {e.mode === 'review' && (
                    <div className='grid gap-2 rounded-lg border p-3'>
                      <div className='flex items-center justify-between gap-2'><Label>Questions posées ({e.questions.length}/5)</Label>{manage && e.questions.length < 5 && <Button size='sm' variant='ghost' onClick={() => setEntry(i, { questions: [...e.questions, { label: '', long: false, required: true }] })}><Plus /> Question</Button>}</div>
                      {e.questions.map((question, k) => {
                        const setQ = (patch: Partial<Question>) => setEntry(i, { questions: e.questions.map((x, n) => (n === k ? { ...x, ...patch } : x)) })
                        return (
                          <div key={k} className='flex flex-wrap items-center gap-3'>
                            <Input className='min-w-48 flex-1' aria-label={`Question ${k + 1}`} maxLength={45} value={question.label} disabled={!manage} placeholder='Nom de ton entreprise' onChange={(x) => setQ({ label: x.target.value })} />
                            <label className='flex items-center gap-2 text-sm'><Switch checked={question.long} disabled={!manage} onCheckedChange={(long) => setQ({ long })} /> Longue</label>
                            <label className='flex items-center gap-2 text-sm'><Switch checked={question.required} disabled={!manage} onCheckedChange={(required) => setQ({ required })} /> Obligatoire</label>
                            {manage && e.questions.length > 1 && <Button size='icon' variant='danger-ghost' aria-label='Retirer la question' onClick={() => setEntry(i, { questions: e.questions.filter((_, n) => n !== k) })}><X /></Button>}
                          </div>
                        )
                      })}
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </Section>

      <Section title='Règles'>
        <div className='grid gap-5 p-4'>
          <div className='grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-3'>
            {number('rp-max', 'Rôles par membre', c.maxRoles, 25, (maxRoles) => set({ maxRoles }), '0 = sans limite. 1 = un nouveau rôle remplace l’ancien.')}
            {number('rp-age', 'Jours sur le serveur', c.minMemberDays, 365, (minMemberDays) => set({ minMemberDays }), 'Ancienneté minimum. 0 = aucune.')}
            {number('rp-wait', 'Attente après un refus (heures)', c.cooldownHours, 720, (cooldownHours) => set({ cooldownHours }), 'Avant de redemander le même rôle.')}
          </div>
          <div className='grid gap-1.5'><Label>Rôles qui n’ont pas accès au panneau</Label><RolesPicker roles={guild.roles} value={c.blockedRoleIds} disabled={!manage} onChange={(blockedRoleIds) => set({ blockedRoleIds })} label='Rôles bloqués' /></div>
        </div>
      </Section>

      {hasReview && (
        <Section title='Validation par le staff' description='Chaque demande arrive dans l’onglet Demandes et, si tu choisis un salon, sur Discord avec les boutons Accepter et Refuser. Personne ne valide sa propre demande.'>
          <div className='grid gap-4 p-4'>
            <div className={`grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2 ${FILL}`}>
              <Select value={reviewGuildId} disabled={!manage} onValueChange={(v) => { setReviewGuildId(v); set({ review: null, reviewerRoleIds: [] }) }}>
                <SelectTrigger aria-label='Serveur des demandes' className='w-full'><SelectValue /></SelectTrigger>
                <SelectContent>{guilds.map((g) => <SelectItem key={g.id} value={g.id}>{g.name}</SelectItem>)}</SelectContent>
              </Select>
              <ChannelSelect channels={reviewers.channels} value={c.review?.channelId ?? null} disabled={!manage} onChange={(v) => set({ review: v ? { guildId: reviewGuildId, channelId: v } : null })} label='Salon des demandes' noneLabel='Dans le panel seulement' />
            </div>
            <div className='grid gap-1.5'><Label>Rôles Discord qui peuvent décider</Label><RolesPicker roles={reviewers.roles} value={c.reviewerRoleIds} disabled={!manage || !c.review} onChange={(reviewerRoleIds) => set({ reviewerRoleIds })} label='Rôles qui peuvent décider' placeholder='Rangs autorisés à traiter les demandes' /></div>
            <label className='flex items-center gap-2 text-sm'><Switch checked={c.pingReviewers} disabled={!manage || !c.review || !c.reviewerRoleIds.length} onCheckedChange={(pingReviewers) => set({ pingReviewers })} /> Mentionner ces rôles à chaque demande</label>
          </div>
        </Section>
      )}

      {manage && !panel && <div className='flex justify-end'><Button loading={save.isPending} disabled={incomplete} onClick={() => save.mutate()}><Save /> {d.enabled ? 'Créer et poster' : 'Créer'}</Button></div>}
      {manage && panel && <SaveBar dirty={dirty} saving={save.isPending} onCancel={() => setD(base)} onSave={() => { if (incomplete) toast.error('Il manque un nom, un salon ou un rôle.'); else save.mutate() }} />}
      {copying && panel && <CopyDialog panel={panel} guilds={guilds.filter((g) => g.id !== guild.id)} onClose={() => setCopying(false)} />}
      {dialog}
    </div>
  )
}

function CopyDialog({ panel, guilds, onClose }: { panel: Panel; guilds: GuildData[]; onClose: () => void }) {
  const qc = useQueryClient()
  const [guildId, setGuildId] = useState(guilds[0]?.id ?? '')
  const copy = useMutation({
    mutationFn: () => api<{ panel: Panel; missing: string[] }>(`/role-claims/panels/${panel.id}/copy`, { method: 'POST', body: { guildId } }),
    onSuccess: ({ missing }) => {
      toast.success('Panneau copié, hors ligne : choisis son salon pour le poster')
      if (missing.length) toast.warning(`Non repris, faute de rôle du même nom : ${missing.join(', ')}`, { duration: 12_000 })
      qc.invalidateQueries({ queryKey: ['role-claims'] })
      onClose()
    },
  })
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader><DialogTitle>Copier « {panel.name} »</DialogTitle><DialogDescription>Les rôles sont retrouvés par leur nom sur l’autre serveur. La copie reste hors ligne tant que tu n’as pas choisi son salon.</DialogDescription></DialogHeader>
        <Select value={guildId} onValueChange={setGuildId}>
          <SelectTrigger aria-label='Serveur de destination' className='w-full'><SelectValue /></SelectTrigger>
          <SelectContent>{guilds.map((g) => <SelectItem key={g.id} value={g.id}>{g.name}</SelectItem>)}</SelectContent>
        </Select>
        <DialogFooter><Button variant='outline' onClick={onClose}>Annuler</Button><Button loading={copy.isPending} disabled={!guildId} onClick={() => copy.mutate()}><Copy /> Copier</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// --- Requests ---------------------------------------------------------------------------------

function Requests({ guild }: { guild: GuildData }) {
  const { can, me } = useMe()
  const qc = useQueryClient()
  const [status, setStatus] = useState<Status | 'all'>('pending')
  const [refusing, setRefusing] = useState<Claim | null>(null)
  const [reason, setReason] = useState('')
  const { data } = useQuery({
    queryKey: ['role-claims', 'requests', guild.id, status],
    queryFn: () => api<{ claims: Claim[] }>(`/role-claims/requests?guildId=${guild.id}${status === 'all' ? '' : `&status=${status}`}`),
    refetchInterval: 30_000,
  })
  const review = useMutation({
    mutationFn: (v: { id: number; approved: boolean; reason?: string }) => api(`/role-claims/requests/${v.id}/review`, { method: 'POST', body: { approved: v.approved, ...(v.reason ? { reason: v.reason } : {}) } }),
    onSuccess: (_, v) => { toast.success(v.approved ? 'Acceptée, le rôle est donné' : 'Refusée, le membre est prévenu'); setRefusing(null); setReason('') },
    onSettled: () => qc.invalidateQueries({ queryKey: ['role-claims'] }),
  })
  return (
    <Section title='Demandes' actions={
      <Select value={status} onValueChange={(v) => setStatus(v as typeof status)}>
        <SelectTrigger className='w-40' aria-label='Statut'><SelectValue /></SelectTrigger>
        <SelectContent><SelectItem value='all'>Toutes</SelectItem>{(Object.keys(STATUS) as Status[]).map((s) => <SelectItem key={s} value={s}>{STATUS[s].label}</SelectItem>)}</SelectContent>
      </Select>
    }>
      {!data ? <Skeleton className='m-4 h-40' /> : !data.claims.length ? <EmptyState title={status === 'pending' ? 'Rien à traiter' : 'Aucune demande'} icon={BadgeCheck} /> : (
        <ul className='divide-y'>
          {data.claims.map((x) => {
            const name = x.user?.name ?? `Membre ${x.userId.slice(-4)}`
            return (
              <li key={x.id} className='flex flex-wrap items-start gap-3 px-4 py-3'>
                <UserAvatar src={x.user?.avatar} name={name} />
                <div className='grid min-w-0 flex-1 basis-48 gap-1 [overflow-wrap:anywhere]'>
                  <div className='flex flex-wrap items-center gap-2 font-medium'>{name}<Pill tone='accent'>@{x.roleName}</Pill><Pill tone={STATUS[x.status].tone}>{STATUS[x.status].label}</Pill></div>
                  {x.answers.map((a, i) => <p key={i} className='text-sm'><span className='text-muted-foreground'>{a.question}</span> {a.answer}</p>)}
                  <p className='text-xs text-muted-foreground'>{dateTime(x.createdAt)}{x.days ? ` · pour ${x.days} j` : ''}{x.reviewer ? ` · par ${x.reviewer.name}` : ''}{x.reason ? ` · ${x.reason}` : ''}</p>
                </div>
                {x.status === 'pending' && can('roleclaims.review') && (x.userId !== me?.user.id || me?.isOwner) && (
                  <div className='flex gap-2'>
                    <Button size='sm' variant='success-outline' disabled={review.isPending} onClick={() => review.mutate({ id: x.id, approved: true })}><Check /> Accepter</Button>
                    <Button size='sm' variant='danger-outline' disabled={review.isPending} onClick={() => setRefusing(x)}><X /> Refuser</Button>
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}
      <ConfirmDialog open={Boolean(refusing)} onOpenChange={(o) => { if (!o) { setRefusing(null); setReason('') } }} title='Refuser cette demande ?' desc='Le membre est prévenu en message privé.' confirmText='Refuser' destructive isLoading={review.isPending}
        handleConfirm={() => refusing && review.mutate({ id: refusing.id, approved: false, reason: reason.trim() || undefined })}>
        <Textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder='Raison (facultatif, envoyée au membre)' maxLength={500} rows={2} aria-label='Raison du refus' />
      </ConfirmDialog>
    </Section>
  )
}
