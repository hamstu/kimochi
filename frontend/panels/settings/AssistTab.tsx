/** Settings → Translation & AI: translation (your DeepL key, Kimochi cloud or this Mac), what shows under each Log line, and the Explain action. */
import { useEffect, useState, type ReactNode } from 'react'
import { Button, Input, Segmented, Select, SettingsPage, SettingsRow, SettingsSection, Switch } from '@kit'
import { ExplainSettingsModal } from '@texthooker/components/ExplainSettingsModal'
import { updateSettings } from '@texthooker/lib/settings'
import { deeplTranslates } from '@texthooker/lib/translateLanguage'
import type { Settings, TranslationProvider } from '@texthooker/lib/types'
import { translationRoute } from '@ui/account'
import type { ReadingMode } from '@ui/line-reading'
import { invoke } from '@tauri-apps/api/core'
import {
  refreshAppleTranslation,
  useAppleTranslation,
  type AppleTranslationStatus
} from '@texthooker/lib/appleTranslation'
import type { Language } from '@ui/languages'
import { useAccount } from '../../bridge/account'
import { useLanguage } from '../../bridge/useLanguage'
import { openSettings } from '../../bridge/tauri'
import { WithReaderSettings } from './ReaderSettingsProvider'

export function AssistTab(): ReactNode {
  return (
    <SettingsPage
      title="Translation & AI"
      description="Help with a line you can't read yet. Both are in each line's menu in the Log."
    >
      <WithReaderSettings>{(settings) => <AssistSections settings={settings} />}</WithReaderSettings>
    </SettingsPage>
  )
}

type Shown = Exclude<TranslationProvider, 'auto'>

/** The choices. A stored `'auto'` (never chosen) shows as what it does now: `shownProvider`. */
const PROVIDERS: { value: Shown; label: string }[] = [
  { value: 'apple', label: 'On this Mac (offline)' },
  { value: 'kimochi', label: 'Kimochi cloud' },
  { value: 'deepl', label: 'Your DeepL key' }
]

const READINGS: { value: ReadingMode; label: string }[] = [
  { value: 'off', label: 'Off' },
  { value: 'furigana', label: 'Furigana' },
  { value: 'hiragana', label: 'Hiragana' },
  { value: 'romaji', label: 'Romaji' }
]

/** Whether this Mac's translation is worth offering: it can translate, or can after a download. */
const appleOffered = (status: AppleTranslationStatus | null): boolean =>
  status === 'installed' || status === 'supported'

/** `'auto'` is Kimochi cloud with Kimochi Cloud, your DeepL key, then this Mac (`translationRoute`). */
function shownProvider(
  provider: TranslationProvider | undefined,
  cloud: boolean,
  deeplKey: string,
  apple: AppleTranslationStatus | null
): Shown {
  if (provider === 'kimochi' || provider === 'deepl' || provider === 'apple') return provider
  return cloud ? 'kimochi' : !deeplKey.trim() && appleOffered(apple) ? 'apple' : 'deepl'
}

/** Which provider translates, and whether it can: DeepL takes only some languages. */
function providerDescription(
  settings: Settings,
  cloud: boolean,
  language: Language,
  apple: AppleTranslationStatus | null
): string {
  const provider = shownProvider(settings.translationProvider, cloud, settings.deeplApiKey, apple)
  if (provider === 'apple') {
    switch (apple) {
      case 'installed':
        return 'Translated on this Mac. Works offline, and nothing is sent anywhere.'
      case 'supported':
        return `Download ${language.name} and English in System Settings → General → Language & Region → Translation Languages.`
      case 'unsupported':
        return `This Mac can't translate from ${language.name}.`
      case 'unavailable':
        return 'Needs macOS 26 or later.'
      default:
        return 'Checking this Mac…'
    }
  }
  if (provider === 'kimochi') {
    return cloud ? 'Uses your Kimochi Cloud monthly translations.' : 'Needs Kimochi Cloud: see Settings → Account.'
  }
  if (!deeplTranslates(language.code)) return `DeepL can't translate from ${language.name}. Choose Kimochi cloud.`
  return translationRoute('deepl', settings.deeplApiKey, cloud)
    ? 'Lines are translated with your DeepL key.'
    : 'Add your DeepL API key below.'
}

function AssistSections({ settings }: { settings: Settings }): ReactNode {
  const { cloud } = useAccount()
  const [language] = useLanguage()
  const [deeplDraft, setDeeplDraft] = useState(settings.deeplApiKey)
  const [explainOpen, setExplainOpen] = useState(false)
  // eslint-disable-next-line react-hooks/set-state-in-effect -- the draft follows outside changes
  useEffect(() => setDeeplDraft(settings.deeplApiKey), [settings.deeplApiKey])
  const apple = useAppleTranslation(language.code)
  const provider = shownProvider(settings.translationProvider, cloud, settings.deeplApiKey, apple)
  // Re-asked when the window comes back, after a download in System Settings.
  useEffect(() => {
    if (provider !== 'apple' || apple !== 'supported') return
    const recheck = (): void => void refreshAppleTranslation(language.code)
    window.addEventListener('focus', recheck)
    return () => window.removeEventListener('focus', recheck)
  }, [provider, apple, language.code])

  const explainSummary =
    settings.explainProvider === 'kimochi'
      ? cloud
        ? 'Kimochi cloud'
        : 'Kimochi cloud (needs Kimochi Cloud, see Settings → Account)'
      : settings.explainProvider === 'claude'
        ? `Claude CLI · ${settings.explainClaudeModel}`
        : `Codex CLI${settings.explainCodexModel ? ` · ${settings.explainCodexModel}` : ''}`

  return (
    <div className="texthooker">
      <SettingsSection title="Translation">
        <SettingsRow label="Translate with" description={providerDescription(settings, cloud, language, apple)}>
          <Select
            aria-label="Translate with"
            value={provider}
            onValueChange={(value) => void updateSettings({ translationProvider: value as TranslationProvider })}
            // Kimochi cloud is offered with Kimochi Cloud, and this Mac where it can translate;
            // each is still listed while it is the choice.
            options={PROVIDERS.filter(
              (p) =>
                p.value === provider ||
                (p.value === 'kimochi' && cloud) ||
                (p.value === 'apple' && appleOffered(apple)) ||
                p.value === 'deepl'
            )}
          />
          {provider === 'kimochi' && !cloud && (
            <Button size="sm" onClick={() => void openSettings('account')}>
              Account…
            </Button>
          )}
          {provider === 'apple' && apple === 'supported' && (
            <Button size="sm" onClick={() => void invoke('apple_translation_open_settings')}>
              System Settings…
            </Button>
          )}
        </SettingsRow>
        <SettingsRow
          label="Translate new lines"
          controlId="assist-auto-translate"
          description={
            provider === 'apple'
              ? 'Each new line in the Log is translated as it arrives, shown under it.'
              : 'Each new line in the Log is translated as it arrives, shown under it. Every line counts against your translations.'
          }
        >
          <Switch
            id="assist-auto-translate"
            checked={settings.autoTranslate}
            onCheckedChange={(value) => void updateSettings({ autoTranslate: value })}
          />
        </SettingsRow>
        {language.code === 'ja' && (
          <SettingsRow
            label="Reading"
            description="How each Log line reads, from your Yomitan dictionaries: over its kanji, or on a line under it."
          >
            <Segmented
              aria-label="Reading"
              value={settings.lineReading ?? 'off'}
              onValueChange={(value) => void updateSettings({ lineReading: value as ReadingMode })}
              options={READINGS}
            />
          </SettingsRow>
        )}
        {provider === 'deepl' && (
          <SettingsRow
            label="DeepL API key"
            controlId="assist-deepl"
            description={settings.deeplApiKey.trim() ? 'Enter your DeepL key' : 'Stored in settings.json.'}
          >
            <Input
              id="assist-deepl"
              type="password"
              mono
              autoComplete="off"
              className="settings-field"
              value={deeplDraft}
              onChange={(e) => setDeeplDraft(e.target.value)}
              onBlur={() => {
                const next = deeplDraft.trim()
                if (next !== settings.deeplApiKey) void updateSettings({ deeplApiKey: next })
              }}
              placeholder="xxxxxxxx-…-xxxxxxxx:fx"
            />
          </SettingsRow>
        )}
      </SettingsSection>

      <SettingsSection title="Explain with AI">
        <SettingsRow label="Provider, model and prompt" description={`${explainSummary}. Also on the E key.`}>
          <Button size="sm" onClick={() => setExplainOpen(true)}>
            Configure…
          </Button>
        </SettingsRow>
      </SettingsSection>
      <ExplainSettingsModal open={explainOpen} onOpenChange={setExplainOpen} settings={settings} />
    </div>
  )
}
