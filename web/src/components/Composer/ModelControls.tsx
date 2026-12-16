import { Cpu, Eye, Gauge } from 'lucide-react';
import { useEffect } from 'react';
import type { AdvisorModel, Effort } from '../../../../shared/protocol';
import { matchesShortcut, useShortcut } from '../../shortcuts';
import { send, useStore } from '../../store';
import Select from '../ui/Select';

const ADVISOR_OPTIONS: { value: string; label: string; hint?: string }[] = [
  { value: 'off', label: 'Advisor: uit' },
  { value: 'opus', label: 'Opus' },
  { value: 'fable', label: 'Fable', hint: 'gebruikt credits' },
  { value: 'sonnet', label: 'Sonnet' },
];

const ADVISOR_LABELS: Record<AdvisorModel, string> = {
  opus: 'Opus',
  fable: 'Fable',
  sonnet: 'Sonnet',
};

const EFFORT_LABELS: Record<Effort, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
};

// "claude-opus-5-5" -> "Opus 5.5"
const prettyModel = (id: string) =>
  id
    .replace(/^claude-/, '')
    .replace(/-(\d+)-(\d+)(-\d{8})?$/, ' $1.$2')
    .replace(/^\w/, (c) => c.toUpperCase());

const ModelControls = () => {
  const models = useStore((s) => s.models);
  const selectedModel = useStore((s) => s.selectedModel);
  const activeModel = useStore((s) => s.model);
  const effort = useStore((s) => s.effort);
  const advisor = useStore((s) => s.advisor);

  const selected = models.find((m) => m.value === selectedModel);
  const isClaude = !selected?.provider;
  const modelLabel = selected?.label ?? (activeModel ? prettyModel(activeModel) : 'Standaard model');
  const efforts = (selected ?? models.find((m) => m.value === 'default'))?.efforts ?? [];

  const effortUpKey = useShortcut('effortUp');
  const effortDownKey = useShortcut('effortDown');

  // Effort hoger of lager, in de volgorde van de lijst.
  useEffect(() => {
    if (efforts.length === 0) {
      return undefined;
    }
    const handleKey = (event: KeyboardEvent) => {
      const up = matchesShortcut(event, 'effortUp');
      if (!up && !matchesShortcut(event, 'effortDown')) {
        return;
      }
      event.preventDefault();
      const current = effort ? efforts.indexOf(effort) : efforts.indexOf('medium');
      const next = Math.min(Math.max((current === -1 ? 0 : current) + (up ? 1 : -1), 0), efforts.length - 1);
      if (efforts[next] !== effort) {
        send({ type: 'set_effort', effort: efforts[next] });
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [efforts, effort]);

  return (
    <>
      <Select
        kaal
        title="Model"
        label={
          <>
            <Cpu size={13} />
            {modelLabel}
          </>
        }
        value={selectedModel}
        options={models.map((m) => ({ value: m.value, label: m.label }))}
        onChange={(model) => send({ type: 'set_model', model })}
      />
      {efforts.length > 0 && (
        <Select
          kaal
          title={`Effort (${effortUpKey} / ${effortDownKey})`}
          label={
            <>
              <Gauge size={13} />
              {effort ? EFFORT_LABELS[effort] : 'Standaard effort'}
            </>
          }
          value={effort}
          options={efforts.map((e) => ({ value: e, label: EFFORT_LABELS[e] }))}
          onChange={(value) => send({ type: 'set_effort', effort: value as Effort })}
        />
      )}
      {isClaude && (
        <Select
          kaal
          toon={advisor ? 'accent' : 'neutraal'}
          title="Advisor-model dat meekijkt (/advisor)"
          label={
            <>
              <Eye size={13} />
              {advisor ? `Advisor: ${ADVISOR_LABELS[advisor]}` : 'Advisor'}
            </>
          }
          value={advisor ?? 'off'}
          options={ADVISOR_OPTIONS}
          onChange={(value) => send({ type: 'set_advisor', advisor: value === 'off' ? null : (value as AdvisorModel) })}
        />
      )}
    </>
  );
};

export default ModelControls;
