import { useEffect, useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { api } from '@/lib/api'
import type { AutomodAction, AutomodConfig, AutomodPayload, Channel, Role } from '@/lib/types'
import { useMe } from '@/hooks/use-me'
import { Page, Section, Pill } from '@/components/app/ui'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { SaveBar, SeeAlso, useDiscardGuard } from '@/components/app/confirm'
import { PROTECTION_SEE_ALSO, others } from '@/features/navigation/see-also'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'

export const Route = createFileRoute('/_authenticated/automod')({
  component: AutomodPage,
})

const NETWORK = '*'
const ACTIONS: { value: AutomodAction; label: string }[] = [
  { value: 'delete', label: 'Supprimer le message' },
  { value: 'warn', label: 'Supprimer + avertir' },
  { value: 'timeout', label: 'Supprimer + exclure temporairement (timeout)' },
  { value: 'kick', label: 'Supprimer + expulser' },
  { value: 'ban', label: 'Supprimer + bannir du serveur' },
  { value: 'network_ban', label: 'Supprimer + bannir du réseau' },
]

function AutomodPage() {
  const { can } = useMe()
  const editable = can('automod.manage')
  const { data, isLoading } = useQuery({ queryKey: ['automod'], queryFn: () => api<AutomodPayload>('/automod') })
  const [target, setTarget] = useState(NETWORK)
  const [dirty, setDirty] = useState(false)
  const { guard, dialog } = useDiscardGuard(dirty)

  const targets = data ? [{ id: NETWORK, name: 'Réglage du réseau', custom: true }, ...data.guilds] : []
  const selectedGuild = data?.guilds.find((g) => g.id === target)
  const config = target === NETWORK ? data?.network : selectedGuild?.config

  return (
    <Page
      title='Automod'
      description='Le réglage du réseau s’applique à tous les serveurs, sauf à ceux que tu personnalises. Personne n’y échappe par défaut, propriétaire compris : il faut cocher « Ignoré par l’automod » sur un rang. Ceux qui gèrent l’automod perdent leur message mais ne sont jamais sanctionnés.'
    >
      <SeeAlso links={others(PROTECTION_SEE_ALSO, '/automod')}>L’automod surveille les messages. Les autres protections :</SeeAlso>
      {isLoading && <Skeleton className='h-96 w-full' />}
      {data && config && (
        <div className='grid grid-cols-1 gap-6 lg:grid-cols-[16rem_minmax(0,1fr)]'>
          <nav aria-label='Serveurs' className='flex gap-1 overflow-x-auto lg:flex-col'>
            {targets.map((t) => (
              <button
                key={t.id}
                type='button'
                onClick={() => { if (t.id !== target) void guard(() => { setDirty(false); setTarget(t.id) }) }}
                aria-current={t.id === target ? 'page' : undefined}
                className='flex shrink-0 items-center justify-between gap-2 rounded-md px-3 py-2 text-start text-sm hover:bg-accent aria-[current=page]:bg-accent aria-[current=page]:font-medium'
              >
                <span className='truncate'>{t.name}</span>
                {t.id !== NETWORK && (t.custom ? <Pill tone='accent'>Personnalisé</Pill> : <span className='text-xs text-muted-foreground'>réseau</span>)}
              </button>
            ))}
          </nav>
          <AutomodForm
            key={`${target}-${JSON.stringify(config)}`}
            target={target}
            initial={config}
            inherited={target !== NETWORK && !selectedGuild?.custom}
            editable={editable}
            onDirty={setDirty}
          />
        </div>
      )}
      {dialog}
    </Page>
  )
}

function NumberField({ id, label, value, onChange, disabled, suffix }: { id: string; label: string; value: number; onChange: (v: number) => void; disabled: boolean; suffix?: string }) {
  return (
    <div className='grid gap-1.5'>
      <Label htmlFor={id}>{label}</Label>
      <div className='flex items-center gap-2'>
        <Input id={id} type='number' min={1} value={value} disabled={disabled} onChange={(e) => onChange(Number(e.target.value))} className='w-24' />
        {suffix && <span className='text-sm text-muted-foreground'>{suffix}</span>}
      </div>
    </div>
  )
}

function ActionField({ id, section, onChange, disabled }: {
  id: string
  section: { action: AutomodAction; timeoutMinutes?: number }
  onChange: (patch: { action?: AutomodAction; timeoutMinutes?: number }) => void
  disabled: boolean
}) {
  return (
    <div className='flex flex-wrap items-end gap-4'>
      <div className='grid gap-1.5'>
        <Label htmlFor={id}>Sanction</Label>
        <Select value={section.action} onValueChange={(v) => onChange({ action: v as AutomodAction })} disabled={disabled}>
          <SelectTrigger id={id} className='w-64'><SelectValue /></SelectTrigger>
          <SelectContent>{ACTIONS.map((a) => <SelectItem key={a.value} value={a.value}>{a.label}</SelectItem>)}</SelectContent>
        </Select>
      </div>
      {section.action === 'timeout' && section.timeoutMinutes !== undefined && (
        <NumberField id={`${id}-minutes`} label='Durée de l’exclusion temporaire' value={section.timeoutMinutes} onChange={(v) => onChange({ timeoutMinutes: v })} disabled={disabled} suffix='minutes' />
      )}
    </div>
  )
}

function Block({ title, description, enabled, onToggle, disabled, children }: {
  title: string
  description: string
  enabled: boolean
  onToggle: (v: boolean) => void
  disabled: boolean
  children: React.ReactNode
}) {
  return (
    <Section title={title} description={description} actions={<Switch checked={enabled} onCheckedChange={onToggle} disabled={disabled} aria-label={`Activer ${title}`} />}>
      {enabled && <div className='grid gap-4 p-4'>{children}</div>}
    </Section>
  )
}

const lines = (list: string[]) => list.join('\n')
const toList = (text: string) => text.split('\n').map((l) => l.trim()).filter(Boolean)

// One item per line. What is typed is shown as it is: a new line or a space at the end would otherwise vanish at once
function ListArea({ value, onChange, ...props }: Omit<React.ComponentProps<typeof Textarea>, 'value' | 'onChange'> & { value: string[]; onChange: (list: string[]) => void }) {
  const [text, setText] = useState(() => lines(value))
  return <Textarea {...props} value={lines(toList(text)) === lines(value) ? text : lines(value)} onChange={(e) => { setText(e.target.value); onChange(toList(e.target.value)) }} />
}

function AutomodForm({ target, initial, inherited, editable, onDirty }: { target: string; initial: AutomodConfig; inherited: boolean; editable: boolean; onDirty: (dirty: boolean) => void }) {
  const qc = useQueryClient()
  const [config, setConfig] = useState(initial)
  const [confirmReset, setConfirmReset] = useState(false)
  const disabled = !editable

  const options = useQuery({
    queryKey: ['automod-options', target],
    queryFn: () => api<{ channels: Channel[]; roles: Role[] }>(`/automod/${target}/options`),
    enabled: target !== NETWORK,
  })

  const dirty = JSON.stringify(config) !== JSON.stringify(initial)
  useEffect(() => { onDirty(dirty) }, [dirty, onDirty])

  const update = <K extends keyof AutomodConfig>(key: K, value: AutomodConfig[K]) => setConfig((c) => ({ ...c, [key]: value }))
  const payload = useQuery({ queryKey: ['automod'], queryFn: () => api<AutomodPayload & { ranks?: { id: number; name: string; color: string | null; level: number }[] }>('/automod') }).data
  const staffRanks = payload?.ranks ?? []
  const commonWords = payload?.commonWords ?? []
  const patch = <K extends 'spam' | 'uploads' | 'scam' | 'invites' | 'words' | 'pings'>(key: K, value: Partial<AutomodConfig[K]>) =>
    setConfig((c) => ({ ...c, [key]: { ...c[key], ...value } }))
  const toggleIn = (key: 'exemptRoles' | 'exemptChannels', id: string) =>
    update(key, config[key].includes(id) ? config[key].filter((v) => v !== id) : [...config[key], id])

  const save = useMutation({
    mutationFn: () => api(`/automod/${encodeURIComponent(target)}`, { method: 'PUT', body: config }),
    onSuccess: () => {
      toast.success(target === NETWORK ? 'Réglage du réseau enregistré' : 'Réglage du serveur enregistré')
      qc.invalidateQueries({ queryKey: ['automod'] })
    },
  })
  const reset = useMutation({
    mutationFn: () => api(`/automod/${target}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.success('Le serveur suit de nouveau le réglage du réseau')
      setConfirmReset(false)
      qc.invalidateQueries({ queryKey: ['automod'] })
    },
  })

  return (
    <div className='grid gap-4'>
      {inherited && (
        <p className='rounded-md border border-dashed px-4 py-3 text-sm text-muted-foreground'>
          Ce serveur suit le réglage du réseau. Modifier et enregistrer ici crée un réglage propre à ce serveur.
        </p>
      )}

      <div className='flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card px-4 py-3'>
        <div className='flex items-center gap-3'>
          <Switch id='automod-enabled' checked={config.enabled} onCheckedChange={(v) => update('enabled', v)} disabled={disabled} />
          <Label htmlFor='automod-enabled' className='text-base'>{config.enabled ? 'Automod actif' : 'Automod désactivé'}</Label>
        </div>
        {editable && (
          <div className='flex gap-2'>
            {target !== NETWORK && !inherited && <Button variant='ghost' onClick={() => setConfirmReset(true)}>Revenir au réglage du réseau</Button>}
            {inherited && !dirty && <Button onClick={() => save.mutate()} disabled={save.isPending}>Personnaliser ce serveur</Button>}
          </div>
        )}
      </div>

      <Block title='Anti-arnaque' description='Liens d’arnaque connus, faux liens Discord ou Steam, messages « nitro gratuit » ou crypto avec un lien.' enabled={config.scam.enabled} onToggle={(v) => patch('scam', { enabled: v })} disabled={disabled}>
        <ActionField id='scam-action' section={config.scam} onChange={(p) => patch('scam', p)} disabled={disabled} />
        <label className='flex items-center gap-2 text-sm'>
          <Checkbox checked={config.scam.blockEveryoneLinks} onCheckedChange={(v) => patch('scam', { blockEveryoneLinks: v === true })} disabled={disabled} />
          Traiter comme une arnaque un @everyone accompagné d’un lien
        </label>
        <div className='grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2'>
          <div className='grid gap-1.5'>
            <Label htmlFor='scam-domains'>Domaines interdits en plus (un par ligne)</Label>
            <ListArea id='scam-domains' rows={4} value={config.scam.customDomains} onChange={(list) => patch('scam', { customDomains: list })} disabled={disabled} placeholder='exemple-arnaque.com' />
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='scam-patterns'>Phrases interdites avec un lien (une par ligne)</Label>
            <ListArea id='scam-patterns' rows={4} value={config.scam.customPatterns} onChange={(list) => patch('scam', { customPatterns: list })} disabled={disabled} placeholder='vend compte' />
          </div>
        </div>
      </Block>

      <Block title='Anti-spam' description='Trop de messages d’un coup, messages répétés, mentions en masse.' enabled={config.spam.enabled} onToggle={(v) => patch('spam', { enabled: v })} disabled={disabled}>
        <div className='flex flex-wrap gap-6'>
          <NumberField id='spam-max' label='Messages maximum' value={config.spam.maxMessages} onChange={(v) => patch('spam', { maxMessages: v })} disabled={disabled} />
          <NumberField id='spam-per' label='En' value={config.spam.perSeconds} onChange={(v) => patch('spam', { perSeconds: v })} disabled={disabled} suffix='secondes' />
          <NumberField id='spam-dup' label='Messages identiques maximum' value={config.spam.maxDuplicates} onChange={(v) => patch('spam', { maxDuplicates: v })} disabled={disabled} />
          <NumberField id='spam-dup-s' label='En' value={config.spam.duplicateSeconds} onChange={(v) => patch('spam', { duplicateSeconds: v })} disabled={disabled} suffix='secondes' />
          <NumberField id='spam-mentions' label='Mentions par message maximum' value={config.spam.maxMentions} onChange={(v) => patch('spam', { maxMentions: v })} disabled={disabled} />
        </div>
        <ActionField id='spam-action' section={config.spam} onChange={(p) => patch('spam', p)} disabled={disabled} />
      </Block>

      <Block title='Anti-envoi massif' description='Trop d’images ou de fichiers dans un message ou en peu de temps.' enabled={config.uploads.enabled} onToggle={(v) => patch('uploads', { enabled: v })} disabled={disabled}>
        <div className='flex flex-wrap gap-6'>
          <NumberField id='up-msg' label='Fichiers par message maximum' value={config.uploads.maxPerMessage} onChange={(v) => patch('uploads', { maxPerMessage: v })} disabled={disabled} />
          <NumberField id='up-max' label='Fichiers maximum' value={config.uploads.maxFiles} onChange={(v) => patch('uploads', { maxFiles: v })} disabled={disabled} />
          <NumberField id='up-per' label='En' value={config.uploads.perSeconds} onChange={(v) => patch('uploads', { perSeconds: v })} disabled={disabled} suffix='secondes' />
        </div>
        <ActionField id='uploads-action' section={config.uploads} onChange={(p) => patch('uploads', p)} disabled={disabled} />
      </Block>

      <Block title='Invitations Discord' description='Liens d’invitation vers d’autres serveurs.' enabled={config.invites.enabled} onToggle={(v) => patch('invites', { enabled: v })} disabled={disabled}>
        <ActionField id='invites-action' section={config.invites} onChange={(p) => patch('invites', p)} disabled={disabled} />
        <label className='flex items-center gap-2 text-sm'>
          <Checkbox checked={config.invites.allowNetwork} onCheckedChange={(v) => patch('invites', { allowNetwork: v === true })} disabled={disabled} />
          Autoriser les invitations vers les serveurs du réseau
        </label>
        <div className='grid gap-1.5'>
          <Label htmlFor='invite-codes'>Autres invitations autorisées (code ou lien, une par ligne)</Label>
          <ListArea id='invite-codes' rows={3} value={config.invites.allowedCodes} onChange={(list) => patch('invites', { allowedCodes: list })} disabled={disabled} placeholder='https://discord.gg/partenaire' />
        </div>
      </Block>

      <Block title='Mots interdits' description='Insultes et mots de ton choix, dans tous les salons et pour tout le monde, propriétaire compris. Seuls passent les salons et rôles exemptés, et les rangs où « Ignoré par l’automod » est coché.' enabled={config.words.enabled} onToggle={(v) => patch('words', { enabled: v })} disabled={disabled}>
        <ActionField id='words-action' section={config.words} onChange={(p) => patch('words', p)} disabled={disabled} />
        <label className='flex items-center gap-2 text-sm'>
          <Checkbox checked={config.words.common} onCheckedChange={(v) => patch('words', { common: v === true })} disabled={disabled} />
          Interdire les insultes courantes
        </label>
        <details className='text-xs text-muted-foreground'>
          <summary className='cursor-pointer'>Voir les {commonWords.length} insultes de la liste</summary>
          <p className='mt-1.5'>{commonWords.join(', ')}</p>
        </details>
        <div className='grid gap-1.5'>
          <Label htmlFor='words-list'>Tes mots interdits (un par ligne)</Label>
          <ListArea id='words-list' rows={4} value={config.words.list} onChange={(list) => patch('words', { list: list })} disabled={disabled} placeholder='un mot ou une expression' />
          <p className='text-xs text-muted-foreground'>500 au plus. Majuscules, accents, pluriel en « s » et lettres remplacées par des chiffres sont reconnus. Les salons de mini-jeux ont aussi leur propre liste, dans Salons auto et mini-jeux.</p>
        </div>
      </Block>

      <Block title='Mentions du staff' description='Empêche les membres de mentionner le staff. Le staff lui-même et les rôles exemptés ne sont pas concernés.' enabled={config.pings.enabled} onToggle={(v) => patch('pings', { enabled: v })} disabled={disabled}>
        <ActionField id='pings-action' section={config.pings} onChange={(p) => patch('pings', p)} disabled={disabled} />
        <fieldset>
          <legend className='mb-2 text-sm font-medium'>Rangs protégés</legend>
          {!staffRanks.length ? <p className='text-sm text-muted-foreground'>Aucun rang créé.</p> : (
            <div className='grid gap-1 sm:grid-cols-2'>
              {staffRanks.map((r) => (
                <label key={r.id} className='flex items-center gap-2 text-sm'>
                  <Checkbox
                    checked={config.pings.protectedRanks.includes(String(r.id))} disabled={disabled}
                    onCheckedChange={(v) => patch('pings', { protectedRanks: v === true ? [...config.pings.protectedRanks, String(r.id)] : config.pings.protectedRanks.filter((id) => id !== String(r.id)) })}
                  />
                  <span style={r.color ? { color: r.color } : undefined}>{r.name}</span>
                </label>
              ))}
            </div>
          )}
          <p className='mt-2 text-xs text-muted-foreground'>Sont protégés : les membres qui ont un de ces rangs, et les rôles Discord liés à ces rangs.</p>
        </fieldset>
        <div className='grid gap-1.5'>
          <Label htmlFor='ping-users'>Personnes protégées en plus (un identifiant Discord par ligne)</Label>
          <ListArea id='ping-users' rows={2} value={config.pings.protectedUsers} onChange={(list) => patch('pings', { protectedUsers: list })} disabled={disabled} placeholder='123456789012345678' />
        </div>
        <label className='flex items-center gap-2 text-sm'>
          <Checkbox checked={config.pings.allowReplies} onCheckedChange={(v) => patch('pings', { allowReplies: v === true })} disabled={disabled} />
          Autoriser la mention automatique quand on répond à un message du staff
        </label>
      </Block>

      {target !== NETWORK && options.data && (
        <Section title='Exemptions de ce serveur' description='Les salons et rôles cochés ne sont jamais contrôlés.'>
          <div className='grid grid-cols-[minmax(0,1fr)] gap-6 p-4 md:grid-cols-2'>
            <fieldset>
              <legend className='mb-2 text-sm font-medium'>Salons</legend>
              <div className='grid max-h-64 gap-1 overflow-y-auto rounded-md border p-2'>
                {options.data.channels.map((c) => (
                  <label key={c.id} className='flex items-center gap-2 rounded px-1.5 py-1 text-sm hover:bg-accent/50'>
                    <Checkbox checked={config.exemptChannels.includes(c.id)} onCheckedChange={() => toggleIn('exemptChannels', c.id)} disabled={disabled} />
                    #{c.name}{c.parent && <span className='text-xs text-muted-foreground'>{c.parent}</span>}
                  </label>
                ))}
              </div>
            </fieldset>
            <fieldset>
              <legend className='mb-2 text-sm font-medium'>Rôles</legend>
              <div className='grid max-h-64 gap-1 overflow-y-auto rounded-md border p-2'>
                {options.data.roles.map((r) => (
                  <label key={r.id} className='flex items-center gap-2 rounded px-1.5 py-1 text-sm hover:bg-accent/50'>
                    <Checkbox checked={config.exemptRoles.includes(r.id)} onCheckedChange={() => toggleIn('exemptRoles', r.id)} disabled={disabled} />
                    {r.name}
                  </label>
                ))}
              </div>
            </fieldset>
          </div>
        </Section>
      )}

      {editable && <SaveBar dirty={dirty} saving={save.isPending} onSave={() => save.mutate()} onCancel={() => setConfig(initial)} message={inherited ? 'Enregistrer crée un réglage propre à ce serveur.' : undefined} />}

      <ConfirmDialog
        open={confirmReset}
        onOpenChange={setConfirmReset}
        title='Revenir au réglage du réseau ?'
        desc='Le réglage propre à ce serveur, y compris ses exemptions, sera supprimé.'
        confirmText='Revenir au réglage du réseau'
        isLoading={reset.isPending}
        handleConfirm={() => reset.mutate()}
      />
    </div>
  )
}
