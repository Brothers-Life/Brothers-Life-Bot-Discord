import { useRef, useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { MessageCircleHeart, Plus, Send, Users, X } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api'
import type { AnnouncementTarget, Channel, MessagePayload, Role } from '@/lib/types'
import { dateTime } from '@/lib/format'
import { useMe } from '@/hooks/use-me'
import { Page, Section, EmptyState, Notice, Pill, StatCards, UserAvatar } from '@/components/app/ui'
import { ChannelSelect } from '@/components/app/pickers'
import { MarkdownTextarea } from '@/components/app/markdown-toolbar'
import { VariableButton, type VariableGroup } from '@/components/app/variable-picker'
import { SaveBar, SeeAlso, useConfirm } from '@/components/app/confirm'
import { EmbedFields, EMPTY_EMBED, cleanEmbed } from '@/features/announcements/embed-editor'
import { DiscordPreview } from '@/features/announcements/discord-preview'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'

// Selects fill their column and cut a long channel or role name instead of widening the page
const FILL = 'min-w-0 [&>[data-slot=select-trigger]]:w-full [&>[data-slot=select-trigger]]:min-w-0 [&_[data-slot=select-value]]:!block [&_[data-slot=select-value]]:min-w-0 [&_[data-slot=select-value]]:truncate'

export const Route = createFileRoute('/_authenticated/city-life')({
  component: CityLifePage,
})

type Target = { guildId: string; channelId: string; roleId: string | null }
type Config = {
  crowd: { enabled: boolean; threshold: number; targets: Target[]; payload: MessagePayload; cooldownHours: number; fromHour: number; toHour: number }
  away: { enabled: boolean; guildId: string | null; roleId: string | null; days: number; payload: MessagePayload; ticketChannelId: string | null }
}
type GuildData = { id: string; name: string; isMain: boolean; channels: Channel[]; roles: Role[] }
type AwayMessage = {
  id: number; userId: string; lastSeenAt: number; sentAt: number; status: 'sent' | 'failed'; answer: string | null
  answeredAt: number | null; user: { name: string; avatar: string | null } | null
}
type Data = {
  config: Config; players: { players: number; max: number }; holders: number | null; lastAnnouncedAt: number | null
  counts: { sent: number; failed: number; answered: number; answers: Record<string, number> }
  messages: AwayMessage[]; answers: Record<string, string>; guilds: GuildData[]
}

const CONSENT_LABEL = '💬 Un petit message si je disparais'
const CROWD_VARIABLES: VariableGroup[] = [{ title: 'Affluence', items: [{ key: 'players', label: 'Joueurs connectés' }, { key: 'max', label: 'Places du serveur' }] }]
const NONE = 'none'

function CityLifePage() {
  const { data } = useQuery({ queryKey: ['city-life'], queryFn: () => api<Data>('/city-life') })
  return (
    <Page title='Vie de la ville' description='Faire revenir du monde : une annonce quand la ville est animée, et un petit message à ceux qui ne jouent plus. Tout est arrêté par défaut.'>
      {data ? <Editor data={data} /> : <Skeleton className='h-96 w-full' />}
    </Page>
  )
}

function Editor({ data }: { data: Data }) {
  const { can } = useMe()
  const manage = can('citylife.manage')
  const qc = useQueryClient()
  const [base, setBase] = useState<Config>(data.config)
  const [d, setD] = useState<Config>(data.config)
  const { confirm, dialog } = useConfirm()
  const dirty = JSON.stringify(d) !== JSON.stringify(base)
  const { crowd, away } = d
  const setCrowd = (patch: Partial<Config['crowd']>) => setD((p) => ({ ...p, crowd: { ...p.crowd, ...patch } }))
  const setAway = (patch: Partial<Config['away']>) => setD((p) => ({ ...p, away: { ...p.away, ...patch } }))
  const setTarget = (i: number, patch: Partial<Target>) => setCrowd({ targets: crowd.targets.map((t, k) => (k === i ? { ...t, ...patch } : t)) })
  const clean = (p: MessagePayload) => ({ content: p.content, embed: cleanEmbed({ ...EMPTY_EMBED, ...p.embed }) })

  const save = useMutation({
    mutationFn: () => api<Config>('/city-life', { method: 'PUT', body: { crowd: { ...crowd, targets: crowd.targets.filter((t) => t.channelId), payload: clean(crowd.payload) }, away: { ...away, payload: clean(away.payload) } } }),
    onSuccess: (saved) => { setBase(saved); setD(saved); toast.success('Réglages enregistrés'); qc.invalidateQueries({ queryKey: ['city-life'] }) },
  })
  const test = useMutation({
    mutationFn: (kind: 'crowd' | 'away') => api('/city-life/test', { method: 'POST', body: { kind } }),
    onSuccess: (_, kind) => toast.success(kind === 'crowd' ? 'Annonce d’essai postée, sans mention' : 'Message d’essai envoyé en message privé'),
  })

  const awayGuild = data.guilds.find((g) => g.id === away.guildId)
  const consentRoles = awayGuild?.roles.filter((r) => r.editable && !r.dangerous && r.id !== awayGuild.id) ?? []
  const first = base.crowd.targets[0]
  const firstName = data.guilds.find((g) => g.id === first?.guildId)?.channels.find((c) => c.id === first?.channelId)?.name

  const askTest = async (kind: 'crowd' | 'away') => {
    const ok = await confirm(kind === 'crowd'
      ? { title: 'Poster un essai ?', desc: `Le message enregistré est posté dans #${firstName ?? 'salon'}, visible de tous, mais sans mentionner personne.`, confirmText: 'Poster l’essai' }
      : { title: 'T’envoyer un essai ?', desc: 'Le message enregistré t’est envoyé en privé, à toi seul. Ses boutons ne changent rien.', confirmText: 'M’envoyer l’essai' })
    if (ok) test.mutate(kind)
  }

  const hours = (id: string, label: string, value: number, max: number, onChange: (n: number) => void) => (
    <div className='grid content-start gap-1.5'>
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} type='number' min={0} max={max} value={value} disabled={!manage} onChange={(e) => onChange(Math.max(0, Math.min(max, Number(e.target.value) || 0)))} />
    </div>
  )

  const sample: Record<string, string> = {
    '{players}': String(data.players.max ? data.players.players : crowd.threshold), '{max}': String(data.players.max || 128),
    '{user}': '@Alex', '{user.name}': 'Alex', '{server}': awayGuild?.name ?? data.guilds.find((g) => g.isMain)?.name ?? 'le serveur',
  }

  return (
    <div className='grid grid-cols-[minmax(0,1fr)] gap-6'>
      <Section title='Annonce quand il y a du monde' description='Une seule annonce quand le seuil est atteint. La suivante attend que la ville redescende sous 80 % du seuil, puis le délai choisi. La précédente est effacée.'
        actions={<Switch checked={crowd.enabled} disabled={!manage} onCheckedChange={(enabled) => setCrowd({ enabled })} aria-label='Activer l’annonce d’affluence' />}>
        <div className='grid gap-5 p-4'>
          <p className='text-sm text-muted-foreground'>
            {data.players.max ? `En ce moment : ${data.players.players} joueurs sur ${data.players.max}.` : 'Aucun relevé du serveur de jeu pour le moment : aucune annonce ne part.'}
            {data.lastAnnouncedAt ? ` Dernière annonce : ${dateTime(data.lastAnnouncedAt)}.` : ''}
          </p>
          <div className='grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2 lg:grid-cols-4'>
            {hours('cl-threshold', 'Seuil de joueurs', crowd.threshold, 2048, (threshold) => setCrowd({ threshold }))}
            {hours('cl-wait', 'Délai entre deux annonces (heures)', crowd.cooldownHours, 168, (cooldownHours) => setCrowd({ cooldownHours }))}
            {hours('cl-from', 'À partir de (heure de Paris)', crowd.fromHour, 23, (fromHour) => setCrowd({ fromHour }))}
            {hours('cl-to', 'Jusqu’à (heure de Paris)', crowd.toHour, 24, (toHour) => setCrowd({ toHour }))}
          </div>
          <div className='grid gap-2'>
            <div className='flex items-center justify-between gap-2'>
              <Label>Salons et rôle à mentionner</Label>
              {manage && crowd.targets.length < 25 && <Button size='sm' variant='outline' onClick={() => setCrowd({ targets: [...crowd.targets, { guildId: (data.guilds.find((g) => g.isMain) ?? data.guilds[0])?.id ?? '', channelId: '', roleId: null }] })}><Plus /> Salon</Button>}
            </div>
            {!crowd.targets.length && <p className='text-sm text-muted-foreground'>Aucun salon choisi.</p>}
            {crowd.targets.map((t, i) => {
              const guild = data.guilds.find((g) => g.id === t.guildId)
              return (
                <div key={i} className={`grid grid-cols-[minmax(0,1fr)] items-center gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto] ${FILL}`}>
                  <Select value={t.guildId || undefined} disabled={!manage} onValueChange={(guildId) => setTarget(i, { guildId, channelId: '', roleId: null })}>
                    <SelectTrigger aria-label='Serveur' className='w-full'><SelectValue placeholder='Serveur' /></SelectTrigger>
                    <SelectContent>{data.guilds.map((g) => <SelectItem key={g.id} value={g.id}>{g.name}</SelectItem>)}</SelectContent>
                  </Select>
                  <ChannelSelect channels={guild?.channels ?? []} value={t.channelId || null} disabled={!manage} onChange={(channelId) => setTarget(i, { channelId: channelId ?? '' })} label='Salon de l’annonce' noneLabel='Choisir un salon' />
                  <Select value={t.roleId ?? NONE} disabled={!manage} onValueChange={(v) => setTarget(i, { roleId: v === NONE ? null : v })}>
                    <SelectTrigger aria-label='Rôle mentionné' className='w-full'><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NONE}>Aucune mention</SelectItem>
                      {guild?.roles.filter((r) => r.id !== guild.id).map((r) => <SelectItem key={r.id} value={r.id}>@{r.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  {manage && <Button size='icon' variant='danger-ghost' className='justify-self-end' aria-label='Retirer le salon' onClick={() => setCrowd({ targets: crowd.targets.filter((_, k) => k !== i) })}><X /></Button>}
                </div>
              )
            })}
          </div>
          <MessageEditor idPrefix='cl-crowd' scope='server' extra={CROWD_VARIABLES} payload={crowd.payload} disabled={!manage} onChange={(payload) => setCrowd({ payload })} sample={sample}
            roleId={crowd.targets[0]?.roleId ?? null} roles={new Map(data.guilds.flatMap((g) => g.roles.map((r) => [r.id, r.name] as const)))} />
          {manage && (
            <div className='flex flex-wrap items-center gap-3'>
              <Button variant='outline' disabled={dirty || !first} loading={test.isPending && test.variables === 'crowd'} onClick={() => void askTest('crowd')}><Send /> Tester</Button>
              <span className='text-xs text-muted-foreground'>{dirty ? 'Enregistre d’abord.' : 'Poste dans le premier salon, sans mention.'}</span>
            </div>
          )}
        </div>
      </Section>

      <Section title='Message aux absents' description='Un seul message privé par absence, jamais de relance. Au plus 5 toutes les quelques minutes, entre 11 h et 21 h (heure de Paris).'
        actions={<Switch checked={away.enabled} disabled={!manage} onCheckedChange={(enabled) => setAway({ enabled })} aria-label='Activer le message aux absents' />}>
        <div className='grid gap-5 p-4'>
          <Notice tone='info' title='Seuls les membres qui ont pris le rôle d’accord le reçoivent'>
            Discord exige l’accord du membre avant de lui écrire ainsi. Crée un rôle, puis propose-le sur la page Rôles à réclamer avec le libellé « {CONSENT_LABEL} ». Il faut aussi un compte Discord relié au jeu. Les membres bannis, en absence déclarée ou déjà en jeu ne reçoivent rien.
          </Notice>
          <SeeAlso links={[{ to: '/role-claims', label: 'Rôles à réclamer', hint: 'pour proposer le rôle d’accord' }]} />
          <div className='grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2'>
            <div className='grid content-start gap-1.5'>
              <Label>Serveur</Label>
              <Select value={away.guildId ?? undefined} disabled={!manage} onValueChange={(guildId) => setAway({ guildId, roleId: null, ticketChannelId: null })}>
                <SelectTrigger aria-label='Serveur du rôle d’accord' className='w-full'><SelectValue placeholder='Choisir un serveur' /></SelectTrigger>
                <SelectContent>{data.guilds.map((g) => <SelectItem key={g.id} value={g.id}>{g.name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className='grid content-start gap-1.5'>
              <Label>Rôle d’accord</Label>
              <Select value={away.roleId ?? undefined} disabled={!manage || !awayGuild} onValueChange={(roleId) => setAway({ roleId })}>
                <SelectTrigger aria-label='Rôle d’accord' className='w-full'><SelectValue placeholder='Choisir un rôle' /></SelectTrigger>
                <SelectContent>
                  {away.roleId && !consentRoles.some((r) => r.id === away.roleId) && <SelectItem value={away.roleId}>rôle supprimé ou non proposable</SelectItem>}
                  {consentRoles.map((r) => <SelectItem key={r.id} value={r.id}>@{r.name}</SelectItem>)}
                </SelectContent>
              </Select>
              {data.holders !== null && away.roleId === base.away.roleId && <p className='text-xs text-muted-foreground'>{data.holders} membre{data.holders > 1 ? 's' : ''} {data.holders > 1 ? 'ont' : 'a'} ce rôle.</p>}
            </div>
            <div className='grid content-start gap-1.5'>
              <Label htmlFor='cl-days'>Jours sans jouer (3 à 90)</Label>
              <Input id='cl-days' type='number' min={3} max={90} value={away.days} disabled={!manage} onChange={(e) => setAway({ days: Number(e.target.value) || 0 })} onBlur={() => setAway({ days: Math.max(3, Math.min(90, away.days || 14)) })} />
              <p className='text-xs text-muted-foreground'>Les absences de plus de 30 jours au-delà sont laissées tranquilles.</p>
            </div>
            <div className={`grid content-start gap-1.5 ${FILL}`}>
              <Label>Salon des tickets (facultatif)</Label>
              <ChannelSelect channels={awayGuild?.channels ?? []} value={away.ticketChannelId} disabled={!manage || !awayGuild} onChange={(ticketChannelId) => setAway({ ticketChannelId })} label='Salon des tickets' noneLabel='Aucun' />
              <p className='text-xs text-muted-foreground'>Proposé à qui répond « {data.answers.someone} ».</p>
            </div>
          </div>
          <MessageEditor idPrefix='cl-away' scope='member' payload={away.payload} disabled={!manage} onChange={(payload) => setAway({ payload })} sample={sample}
            buttons={[Object.values(data.answers), ['Ne plus recevoir']]} />
          {manage && (
            <div className='flex flex-wrap items-center gap-3'>
              <Button variant='outline' disabled={dirty} loading={test.isPending && test.variables === 'away'} onClick={() => void askTest('away')}><Send /> Tester</Button>
              <span className='text-xs text-muted-foreground'>{dirty ? 'Enregistre d’abord.' : 'Envoyé à toi seul.'}</span>
            </div>
          )}
        </div>
      </Section>

      <Section title='Réponses (90 derniers jours)'>
        <div className='grid gap-4 p-4'>
          <StatCards items={[
            { label: 'Messages envoyés', value: data.counts.sent, icon: MessageCircleHeart },
            { label: 'Ont répondu', value: data.counts.answered, icon: Users },
            { label: 'Non remis', value: data.counts.failed, icon: X },
          ]} />
          <div className='flex flex-wrap gap-2'>{Object.entries(data.answers).map(([key, label]) => <Pill key={key}>{label} : {data.counts.answers[key] ?? 0}</Pill>)}</div>
        </div>
        {!data.messages.length ? <EmptyState title='Aucun message envoyé' icon={MessageCircleHeart} /> : (
          <ul className='divide-y border-t'>
            {data.messages.map((m) => {
              const name = m.user?.name ?? `Membre ${m.userId.slice(-4)}`
              return (
                <li key={m.id} className='flex flex-wrap items-center gap-3 px-4 py-3'>
                  <UserAvatar src={m.user?.avatar} name={name} />
                  <div className='grid min-w-40 flex-1'>
                    <span className='truncate font-medium'>{name}</span>
                    <span className='text-xs text-muted-foreground'>Envoyé {dateTime(m.sentAt)} · dernier passage en jeu {dateTime(m.lastSeenAt)}</span>
                  </div>
                  {m.status === 'failed' ? <Pill tone='danger'>Non remis</Pill> : m.answer ? <Pill tone='success'>{data.answers[m.answer] ?? m.answer}</Pill> : <Pill>Sans réponse</Pill>}
                </li>
              )
            })}
          </ul>
        )}
      </Section>

      {manage && <SaveBar dirty={dirty} saving={save.isPending} onCancel={() => setD(base)} onSave={() => save.mutate()} />}
      {dialog}
    </div>
  )
}

// Text and embed of a message, with what members will see next to it
function MessageEditor({ payload, onChange, disabled, idPrefix, scope, extra, sample, buttons, roleId, roles }: {
  payload: MessagePayload
  onChange: (p: MessagePayload) => void
  disabled: boolean
  idPrefix: string
  scope: 'member' | 'server'
  extra?: VariableGroup[]
  sample: Record<string, string>
  buttons?: string[][]
  roleId?: string | null
  roles?: Map<string, string>
}) {
  const box = useRef<HTMLDivElement>(null)
  const embed = { ...EMPTY_EMBED, ...payload.embed }
  const fill = (text: string) => text.replace(/\{[a-z.]+\}/gi, (key) => sample[key] ?? key)
  const shown = { ...embed, title: fill(embed.title), description: fill(embed.description), authorName: fill(embed.authorName), footerText: fill(embed.footerText), fields: embed.fields.map((f) => ({ ...f, name: fill(f.name), value: fill(f.value) })) }
  const target: AnnouncementTarget | undefined = roleId ? { guildId: '', channelId: '', ping: 'roles', roleIds: [roleId], publish: false } : undefined
  return (
    <div className='grid grid-cols-[minmax(0,1fr)] gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,28rem)]'>
      <div className='grid content-start gap-3' ref={box}>
        <div className='grid gap-1.5'>
          <Label htmlFor={`${idPrefix}-content`}>Texte</Label>
          <MarkdownTextarea id={`${idPrefix}-content`} rows={6} maxLength={2000} value={payload.content} disabled={disabled} onChange={(e) => onChange({ ...payload, content: e.target.value })} />
          <div><VariableButton scope={scope} container={box} extra={extra} disabled={disabled} /></div>
        </div>
        <label className='flex items-center gap-2 text-sm font-medium'>
          <Switch checked={embed.enabled} disabled={disabled} onCheckedChange={(enabled) => onChange({ ...payload, embed: { ...embed, enabled } })} /> Embed
        </label>
        {embed.enabled && <EmbedFields idPrefix={idPrefix} embed={embed} disabled={disabled} onChange={(patch) => onChange({ ...payload, embed: { ...embed, ...patch } })} />}
      </div>
      <div className='grid content-start gap-0 xl:sticky xl:top-20 xl:self-start' aria-label='Aperçu du message'>
        <DiscordPreview content={fill(payload.content)} embed={shown} target={target} roles={roles ?? new Map()} />
        {buttons && (
          <div className='-mt-2 grid gap-2 rounded-b-lg bg-[#313338] pt-1 pe-4 pb-4 ps-[4.5rem]'>
            {buttons.map((row, i) => (
              <div key={i} className='flex flex-wrap gap-2'>
                {row.map((label) => <span key={label} className='rounded bg-[#4e5058] px-3 py-1.5 text-sm font-medium text-white'>{label}</span>)}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
