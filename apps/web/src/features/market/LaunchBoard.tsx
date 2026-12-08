import { useMemo, useState, type DragEvent } from 'react';
import { ArrowLeft, ArrowRight, CalendarDays, CheckCircle2, ChevronDown, Circle, CircleDot, Pencil, Plus, UserRound } from 'lucide-react';
import { Badge, Button, Card, Field, Input, Modal, ProgressBar, Select, Textarea } from '@/components/ui';
import { Segmented, useMediaQuery } from '@/portals/ops/components/opsa/ui';
import { cairoToday, dateOnly, num } from '@/lib/format';
import { cn } from '@/lib/cn';
import { useI18n } from '@/i18n';
import { useStudyMutations } from './data';
import { useTaskText } from './shared';
import { TASK_PHASES, TASK_STATUSES, type LaunchTask, type MarketSummary, type TaskPhase, type TaskStatus } from './types';

const ROLES = ['OPS_MANAGER', 'DISPATCHER', 'HUB_OPERATOR', 'SUPPORT', 'FINANCE', 'SUPER_ADMIN'];
const STATUS_ICON: Record<TaskStatus, typeof Circle> = { TODO: Circle, DOING: CircleDot, DONE: CheckCircle2 };

/** To do / Doing / Done, grouped by phase. Buttons (keyboard) and drag-and-drop (mouse) both move cards. */
export function LaunchBoard({ studyId, s, tasks, canEdit }: { studyId: string; s: MarketSummary; tasks: LaunchTask[]; canEdit: boolean }) {
  const { t, dir } = useI18n();
  const { updateTask, addTask } = useStudyMutations(studyId);
  const text = useTaskText(s);
  const desktop = useMediaQuery('(min-width: 1024px)');
  const [mobileCol, setMobileCol] = useState<TaskStatus>('TODO');
  const [phase, setPhase] = useState<TaskPhase | 'ALL'>('ALL');
  const [editing, setEditing] = useState<LaunchTask | null>(null);
  const [adding, setAdding] = useState(false);
  const [dragOver, setDragOver] = useState<TaskStatus | null>(null);
  // Phase groups the user opened or closed, per column (`TODO:SETUP`). By default a column shows its first phase open.
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const today = cairoToday();

  const visible = useMemo(() => tasks.filter((x) => phase === 'ALL' || x.phase === phase), [tasks, phase]);
  const done = tasks.filter((x) => x.status === 'DONE').length;
  const count = (st: TaskStatus) => visible.filter((x) => x.status === st).length;

  const move = (task: LaunchTask, status: TaskStatus) => {
    if (task.status !== status) updateTask.mutate({ taskId: task.id, body: { status } });
  };
  const onDrop = (status: TaskStatus) => (e: DragEvent) => {
    e.preventDefault();
    setDragOver(null);
    const id = e.dataTransfer.getData('text/plain');
    const task = tasks.find((x) => x.id === id);
    if (task && canEdit) move(task, status);
  };

  const column = (st: TaskStatus) => {
    const list = visible.filter((x) => x.status === st);
    const phases = TASK_PHASES.filter((p) => list.some((x) => x.phase === p));
    const Icon = STATUS_ICON[st];
    return (
      <div
        key={st}
        onDragOver={(e) => {
          if (!canEdit) return;
          e.preventDefault();
          setDragOver(st);
        }}
        onDragLeave={() => setDragOver((d) => (d === st ? null : d))}
        onDrop={onDrop(st)}
        className={cn('min-w-0 rounded-2xl border border-ink-100 bg-ink-50/70 p-3 transition-colors dark:border-ink-800 dark:bg-ink-900/60', dragOver === st && 'border-turtle-400 bg-turtle-50 dark:bg-turtle-950/40')}
        aria-label={t(`market.board.status.${st}`)}
        role="region"
      >
        {desktop && (
          <h3 className="mb-3 flex items-center gap-2 px-1 text-sm font-semibold text-ink-800 dark:text-ink-100">
            <Icon className={cn('h-4 w-4', st === 'DONE' ? 'text-turtle-600' : st === 'DOING' ? 'text-violet-600' : 'text-ink-400')} />
            {t(`market.board.status.${st}`)}
            <span className="ltr rounded-full bg-white px-2 text-xs text-ink-500 dark:bg-ink-800">{num(list.length)}</span>
          </h3>
        )}
        {!list.length && <p className="px-1 py-6 text-center text-sm text-ink-400">{t('market.board.empty')}</p>}
        <div className="space-y-4">
          {phases.map((p, pi) => {
            const gk = `${st}:${p}`;
            const n = list.filter((x) => x.phase === p).length;
            const open = toggled[gk] ?? (st !== 'TODO' || pi === 0 || phase !== 'ALL');
            return (
            <div key={p}>
              <button
                type="button"
                aria-expanded={open}
                onClick={() => setToggled((m) => ({ ...m, [gk]: !open }))}
                className="mb-1.5 flex w-full items-center justify-between gap-2 rounded-md px-1 py-0.5 text-start text-[11px] font-semibold uppercase tracking-wide text-ink-500 hover:text-ink-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-turtle-500 dark:hover:text-ink-200"
              >
                <span>{t(`market.board.phase.${p}`)} <span className="ltr font-medium normal-case text-ink-400">· {num(n)}</span></span>
                <ChevronDown className={cn('h-3.5 w-3.5 shrink-0 transition-transform', !open && (dir === 'rtl' ? 'rotate-90' : '-rotate-90'))} />
              </button>
              {open && <ul className="space-y-2">
                {list.filter((x) => x.phase === p).map((task) => {
                  const { title, detail } = text(task);
                  const overdue = task.status !== 'DONE' && !!task.dueDate && task.dueDate < today;
                  const i = TASK_STATUSES.indexOf(task.status);
                  const prev = TASK_STATUSES[i - 1];
                  const next = TASK_STATUSES[i + 1];
                  const Back = dir === 'rtl' ? ArrowRight : ArrowLeft;
                  const Fwd = dir === 'rtl' ? ArrowLeft : ArrowRight;
                  return (
                    <li
                      key={task.id}
                      draggable={canEdit}
                      onDragStart={(e) => {
                        e.dataTransfer.setData('text/plain', task.id);
                        e.dataTransfer.effectAllowed = 'move';
                      }}
                      className={cn(
                        'rounded-xl border bg-white p-3 shadow-sm dark:bg-ink-900',
                        overdue ? 'border-red-300 dark:border-red-800' : 'border-ink-100 dark:border-ink-800',
                        canEdit && 'cursor-grab active:cursor-grabbing',
                      )}
                    >
                      <p className={cn('text-sm font-semibold leading-snug text-ink-900 dark:text-white', task.status === 'DONE' && 'text-ink-500 line-through decoration-ink-300 dark:text-ink-400')}>{title}</p>
                      {detail && <p className="mt-1 line-clamp-3 text-xs leading-relaxed text-ink-500">{detail}</p>}
                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        <Badge tone="neutral"><UserRound className="h-3 w-3" />{task.ownerRole ? t(`role.${task.ownerRole}`) : t('market.board.noOwner')}</Badge>
                        {task.dueDate && (
                          <Badge tone={overdue ? 'danger' : 'neutral'}>
                            <CalendarDays className="h-3 w-3" />
                            {overdue && <span>{t('market.board.overdue')} ·</span>}
                            {dateOnly(`${task.dueDate}T12:00:00Z`)}
                          </Badge>
                        )}
                      </div>
                      {canEdit && (
                        <div className="mt-2 flex items-center justify-between gap-1 border-t border-ink-100 pt-2 dark:border-ink-800">
                          <div className="flex items-center gap-1">
                            {prev && (
                              <Button size="xs" variant="ghost" icon={<Back className="h-3.5 w-3.5" />} onClick={() => move(task, prev)} aria-label={t('market.board.moveTo', { task: title, status: t(`market.board.status.${prev}`) })}>
                                {t(`market.board.status.${prev}`)}
                              </Button>
                            )}
                            {next && (
                              <Button size="xs" variant={next === 'DONE' ? 'primary' : 'outline'} iconEnd={<Fwd className="h-3.5 w-3.5" />} onClick={() => move(task, next)} aria-label={t('market.board.moveTo', { task: title, status: t(`market.board.status.${next}`) })}>
                                {t(`market.board.status.${next}`)}
                              </Button>
                            )}
                          </div>
                          <Button size="xs" variant="ghost" icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => setEditing(task)} aria-label={`${t('market.board.edit')}: ${title}`} />
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>}
            </div>
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <div>
      <Card className="mb-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between lg:gap-8">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-ink-800 dark:text-ink-100">{t('market.board.progress', { done: num(done), total: num(tasks.length) })}</p>
            <ProgressBar value={tasks.length ? done / tasks.length : 0} className="mt-2" />
          </div>
          <div className="flex items-center gap-2">
            <div className="min-w-0 flex-1 sm:w-64 sm:flex-none">
              <Select
                aria-label={t('market.board.phase')}
                value={phase}
                onChange={(e) => setPhase(e.target.value as TaskPhase | 'ALL')}
                options={[{ value: 'ALL', label: t('market.board.filterPhase') }, ...TASK_PHASES.map((p) => ({ value: p, label: t(`market.board.phase.${p}`) }))]}
              />
            </div>
            {canEdit && <Button icon={<Plus className="h-4 w-4" />} onClick={() => setAdding(true)}>{t('market.board.add')}</Button>}
          </div>
        </div>
      </Card>
      {desktop ? (
        <div className="grid grid-cols-3 gap-4">{TASK_STATUSES.map(column)}</div>
      ) : (
        <>
          <Segmented<TaskStatus> value={mobileCol} onChange={setMobileCol} className="mb-3 w-full" options={TASK_STATUSES.map((st) => ({ value: st, label: t(`market.board.status.${st}`), count: count(st) }))} />
          {column(mobileCol)}
        </>
      )}
      {editing && <EditTask task={editing} title={text(editing).title} onClose={() => setEditing(null)} onSave={(body) => updateTask.mutate({ taskId: editing.id, body }, { onSuccess: () => setEditing(null) })} saving={updateTask.isPending} />}
      {adding && <AddTask onClose={() => setAdding(false)} saving={addTask.isPending} onSave={(body) => addTask.mutate(body, { onSuccess: () => setAdding(false) })} />}
    </div>
  );
}

function RoleSelect({ value, onChange, id }: { value: string; onChange: (v: string) => void; id: string }) {
  const { t } = useI18n();
  const opts = [{ value: '', label: t('market.board.noOwner') }, ...ROLES.map((r) => ({ value: r, label: t(`role.${r}`) }))];
  if (value && !ROLES.includes(value)) opts.push({ value, label: value });
  return <Select id={id} value={value} onChange={(e) => onChange(e.target.value)} options={opts} />;
}

function EditTask({ task, title, onClose, onSave, saving }: { task: LaunchTask; title: string; onClose: () => void; onSave: (b: { status: TaskStatus; ownerRole: string | null; dueDate: string | null }) => void; saving: boolean }) {
  const { t } = useI18n();
  const [status, setStatus] = useState<TaskStatus>(task.status);
  const [owner, setOwner] = useState(task.ownerRole ?? '');
  const [due, setDue] = useState(task.dueDate ?? '');
  return (
    <Modal
      open
      onClose={onClose}
      title={t('market.board.edit')}
      description={title}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>{t('action.cancel')}</Button>
          <Button loading={saving} onClick={() => onSave({ status, ownerRole: owner || null, dueDate: due || null })}>{t('action.save')}</Button>
        </>
      }
    >
      <div className="grid gap-4">
        <Field label={t('market.board.move')}>
          {(id) => <Select id={id} value={status} onChange={(e) => setStatus(e.target.value as TaskStatus)} options={TASK_STATUSES.map((st) => ({ value: st, label: t(`market.board.status.${st}`) }))} />}
        </Field>
        <Field label={t('market.board.owner')}>
          {(id) => <RoleSelect id={id} value={owner} onChange={setOwner} />}
        </Field>
        <Field label={t('market.board.due')}>
          {(id) => <Input id={id} type="date" value={due} onChange={(e) => setDue(e.target.value)} />}
        </Field>
      </div>
    </Modal>
  );
}

function AddTask({ onClose, onSave, saving }: { onClose: () => void; onSave: (b: { phase: TaskPhase; title: string; detail?: string; ownerRole?: string; dueDate?: string }) => void; saving: boolean }) {
  const { t } = useI18n();
  const [phase, setPhase] = useState<TaskPhase>('WEEKS_1_2');
  const [title, setTitle] = useState('');
  const [detail, setDetail] = useState('');
  const [owner, setOwner] = useState('OPS_MANAGER');
  const [due, setDue] = useState('');
  const valid = title.trim().length >= 2;
  return (
    <Modal
      open
      onClose={onClose}
      title={t('market.board.addTitle')}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>{t('action.cancel')}</Button>
          <Button loading={saving} disabled={!valid} onClick={() => onSave({ phase, title: title.trim(), detail: detail.trim() || undefined, ownerRole: owner || undefined, dueDate: due || undefined })}>{t('market.board.add')}</Button>
        </>
      }
    >
      <div className="grid gap-4">
        <Field label={t('market.board.taskTitle')} required>
          {(id) => <Input id={id} value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} autoFocus />}
        </Field>
        <Field label={t('market.board.taskDetail')}>
          {(id) => <Textarea id={id} value={detail} maxLength={2000} rows={3} onChange={(e) => setDetail(e.target.value)} />}
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('market.board.phase')}>
            {(id) => <Select id={id} value={phase} onChange={(e) => setPhase(e.target.value as TaskPhase)} options={TASK_PHASES.map((p) => ({ value: p, label: t(`market.board.phase.${p}`) }))} />}
          </Field>
          <Field label={t('market.board.owner')}>
            {(id) => <RoleSelect id={id} value={owner} onChange={setOwner} />}
          </Field>
        </div>
        <Field label={t('market.board.due')}>
          {(id) => <Input id={id} type="date" value={due} onChange={(e) => setDue(e.target.value)} />}
        </Field>
      </div>
    </Modal>
  );
}
