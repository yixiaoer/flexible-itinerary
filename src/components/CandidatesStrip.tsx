import { useEffect, useRef, useState } from 'react'
import { useDroppable } from '@dnd-kit/core'
import {
  SortableContext,
  horizontalListSortingStrategy,
  useSortable,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import type { Block } from '../types'
import { UNSCHEDULED_ID } from '../types'
import { useTripStore } from '../store/trip'
import { useSettings } from '../store/settings'
import { t } from '../i18n/messages'
import { fmtDuration } from '../lib/time'
import {
  CANDIDATE_SUGGESTION_TIMEOUT_MS,
  makeEmptyBlock,
  suggestCandidates,
} from '../lib/planner'
import { getLLMErrorMessage, LLMError } from '../lib/llm'
import { Alert, Button, ErrorState, CountBadge, Modal, PanelHeader, SelectableCard } from './ui'

interface Props {
  selectedBlockId: string | null
  onSelect: (id: string | null) => void
  onEdit: (b: Block) => void
  dropIndex?: number | null
  activeBlockId?: string | null
}

export function CandidatesStrip({ selectedBlockId, onSelect, onEdit, dropIndex, activeBlockId }: Props) {
  const trip = useTripStore((s) => s.trip)
  const addBlock = useTripStore((s) => s.addBlock)
  const appendUnscheduled = useTripStore((s) => s.appendUnscheduled)
  const locale = useSettings((s) => s.locale)
  const llm = useSettings((s) => s.llm)
  const { setNodeRef, isOver } = useDroppable({ id: UNSCHEDULED_ID })

  const [busy, setBusy] = useState(false)
  const [elapsedSeconds, setElapsedSeconds] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [suggestions, setSuggestions] = useState<Block[] | null>(null)
  const [selectedSuggestionIds, setSelectedSuggestionIds] = useState<Set<string>>(new Set())
  const requestRef = useRef<AbortController | null>(null)

  const list = trip?.unscheduled ?? []

  useEffect(() => {
    requestRef.current?.abort()
    setBusy(false)
    setError(null)
    setSuggestions(null)
    setSelectedSuggestionIds(new Set())
  }, [trip?.id])

  useEffect(() => () => requestRef.current?.abort(), [])

  useEffect(() => {
    if (!busy) {
      setElapsedSeconds(0)
      return
    }
    const startedAt = Date.now()
    const timer = window.setInterval(() => {
      setElapsedSeconds(Math.floor((Date.now() - startedAt) / 1000))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [busy])

  const aiSuggest = async () => {
    if (busy) {
      requestRef.current?.abort()
      return
    }
    if (!trip) return
    if (!llm.apiKey) {
      setError(t(locale, 'fillKeyFirst'))
      return
    }
    setError(null)
    setBusy(true)
    const controller = new AbortController()
    requestRef.current = controller
    try {
      const blocks = await suggestCandidates(trip, llm, locale, controller.signal)
      setSuggestions(blocks)
      setSelectedSuggestionIds(new Set(blocks.map((block) => block.id)))
    } catch (e) {
      if (!(e instanceof LLMError && e.kind === 'cancelled')) {
        setError(getLLMErrorMessage(e, locale))
      }
    } finally {
      requestRef.current = null
      setBusy(false)
    }
  }

  const closeSuggestions = () => {
    setSuggestions(null)
    setSelectedSuggestionIds(new Set())
  }

  const toggleSuggestion = (id: string) => {
    setSelectedSuggestionIds((selected) => {
      const next = new Set(selected)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const applySuggestions = () => {
    if (!suggestions) return
    appendUnscheduled(suggestions.filter((block) => selectedSuggestionIds.has(block.id)))
    closeSuggestions()
  }

  return (
    <div
      ref={setNodeRef}
      className={`surface-glass mb-4 overflow-hidden transition ${
        isOver ? 'ring-2 ring-brand-200' : ''
      }`}
    >
      <PanelHeader
        className="flex-wrap"
        icon={<span className="h-2 w-2 rounded-full bg-brand-500" />}
        title={t(locale, 'candidatesTitle')}
        meta={<CountBadge>{list.length}</CountBadge>}
        actions={
          <>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => addBlock(UNSCHEDULED_ID, makeEmptyBlock())}
            >
              {t(locale, 'addCandidate')}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={aiSuggest}
              title={busy ? t(locale, 'cancelAiRequest') : t(locale, 'aiSuggestMore')}
            >
              {busy ? t(locale, 'cancelAiRequest') : t(locale, 'aiSuggestMore')}
            </Button>
          </>
        }
      />

      {error && (
        <ErrorState message={error} className="mx-4 mt-3 text-xs" />
      )}

      {busy && (
        <Alert variant="info" className="mx-4 mt-3 text-xs leading-5">
          {t(locale, 'aiSuggestionProgress')(
            llm.model,
            elapsedSeconds,
            CANDIDATE_SUGGESTION_TIMEOUT_MS / 1000,
          )}
        </Alert>
      )}

      <SortableContext items={list.map((b) => b.id)} strategy={horizontalListSortingStrategy}>
        {list.length === 0 ? (
          <div className="px-4 py-5 text-center">
            {dropIndex === 0 && (
              <div className="mx-auto mb-3 h-3 max-w-md rounded-full bg-brand-50/25">
                <div className="mx-auto h-px max-w-[80%] translate-y-1.5 rounded-full bg-gradient-to-r from-brand-400/45 via-accent-400/35 to-transparent" />
              </div>
            )}
            <div className="text-sm font-medium text-ink-500">{t(locale, 'candidatesEmpty')}</div>
          </div>
        ) : (
          <div className="kanban-scroll flex gap-3 overflow-x-auto px-4 py-4">
            {list.map((b, index) => (
              <div key={b.id} className="flex shrink-0 items-stretch gap-3">
                {dropIndex === index && <HorizontalDropIndicator />}
                <CandidateCard
                  block={b}
                  selected={selectedBlockId === b.id}
                  onSelect={() => onSelect(b.id)}
                  onEdit={() => onEdit(b)}
                  dragging={activeBlockId === b.id}
                />
              </div>
            ))}
            {dropIndex === list.length && <HorizontalDropIndicator />}
          </div>
        )}
      </SortableContext>

      {suggestions && (
        <Modal
          title={t(locale, 'aiCandidatePreviewTitle')}
          onClose={closeSuggestions}
          maxWidthClassName="max-w-2xl"
          bodyClassName="space-y-3"
          footer={
            <>
              <span className="mr-auto text-xs text-ink-500">
                {t(locale, 'aiCandidatesSelected')(selectedSuggestionIds.size)}
              </span>
              <Button variant="outline" onClick={closeSuggestions}>
                {t(locale, 'cancel')}
              </Button>
              <Button
                variant="primary"
                disabled={selectedSuggestionIds.size === 0}
                onClick={applySuggestions}
              >
                {t(locale, 'addSelectedCandidates')}
              </Button>
            </>
          }
        >
          <Alert variant="info" className="min-w-0 break-words text-xs leading-5">
            {t(locale, 'aiCandidatePreviewHint')}
          </Alert>
          <div className="grid min-w-0 gap-3 sm:grid-cols-2">
            {suggestions.map((block) => {
              const checked = selectedSuggestionIds.has(block.id)
              return (
                <button
                  key={block.id}
                  type="button"
                  aria-pressed={checked}
                  className={`min-w-0 overflow-hidden rounded-2xl border p-4 text-left transition ${
                    checked
                      ? 'border-brand-300 bg-brand-50/70 ring-2 ring-brand-100'
                      : 'border-ink-200 bg-white hover:border-brand-200'
                  }`}
                  onClick={() => toggleSuggestion(block.id)}
                >
                  <div className="flex items-start gap-3">
                    <span
                      aria-hidden="true"
                      className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border text-[10px] ${
                        checked
                          ? 'border-brand-500 bg-brand-500 text-white'
                          : 'border-ink-300 bg-white text-transparent'
                      }`}
                    >
                      ✓
                    </span>
                    <div className="min-w-0">
                      <div className={`mb-1 text-[11px] font-semibold ${
                        checked ? 'text-brand-700' : 'text-ink-500'
                      }`}>
                        {checked
                          ? t(locale, 'candidatePreviewSelected')
                          : t(locale, 'candidatePreviewSelect')}
                      </div>
                      <div className="break-words font-medium text-ink-900">{block.title}</div>
                      {block.place?.address && (
                        <div className="mt-0.5 break-words text-xs text-ink-500">{block.place.address}</div>
                      )}
                      {block.place?.intro && (
                        <p className="mt-2 break-words text-xs leading-5 text-ink-600">{block.place.intro}</p>
                      )}
                      <div className="mt-2 break-words text-xs text-ink-400">
                        {fmtDuration(block.durationMin, locale)}
                        {block.notes ? ` · ${block.notes}` : ''}
                      </div>
                    </div>
                  </div>
                </button>
              )
            })}
          </div>
        </Modal>
      )}
    </div>
  )
}

interface CardProps {
  block: Block
  selected: boolean
  onSelect: () => void
  onEdit: () => void
  dragging?: boolean
}

function CandidateCard({ block, selected, onSelect, onEdit, dragging = false }: CardProps) {
  const removeBlock = useTripStore((s) => s.removeBlock)
  const locale = useSettings((s) => s.locale)
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: block.id })

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.35 : 1,
  }

  const dpLabel =
    block.daypart === 'ANY'
      ? t(locale, 'daypartFlexible')
      : block.daypart === 'AM'
        ? t(locale, 'morning')
        : block.daypart === 'PM'
          ? t(locale, 'afternoon')
          : block.daypart === 'EVE'
            ? t(locale, 'evening')
            : ''

  return (
    <SelectableCard
      ref={setNodeRef}
      style={style}
      onClick={onSelect}
      selected={selected}
      className={`group relative flex w-[220px] shrink-0 flex-col gap-1 bg-white/90 px-3.5 py-3 shadow-sm hover:-translate-y-0.5 hover:shadow-card ${
        dragging ? 'grayscale ring-1 ring-brand-200/70' : ''
      }`}
      {...attributes}
      {...listeners}
    >
      <div className="truncate text-sm font-medium text-ink-900">
        {block.title || (locale === 'zh' ? '未命名' : 'Untitled')}
      </div>
      {block.place?.name && block.place.name !== block.title && (
        <div className="truncate text-caption text-ink-500">{block.place.name}</div>
      )}
      <div className="mt-0.5 flex items-center gap-1 text-caption text-ink-400">
        {dpLabel && <span>{dpLabel}</span>}
        {dpLabel && <span>·</span>}
        <span>{fmtDuration(block.durationMin, locale)}</span>
      </div>

      <div className="absolute right-1 top-1 flex items-center gap-0.5 opacity-100 transition md:opacity-0 md:group-hover:opacity-100">
        <button
          className="icon-btn h-6 w-6"
          onClick={(e) => {
            e.stopPropagation()
            onEdit()
          }}
          title={t(locale, 'edit')}
          aria-label={t(locale, 'edit')}
        >
          ✎
        </button>
        <button
          className="icon-btn h-6 w-6 hover:bg-red-50 hover:text-red-600"
          onClick={(e) => {
            e.stopPropagation()
            removeBlock(UNSCHEDULED_ID, block.id)
          }}
          title={t(locale, 'delete')}
          aria-label={t(locale, 'delete')}
        >
          ✕
        </button>
      </div>
    </SelectableCard>
  )
}

function HorizontalDropIndicator() {
  return (
    <div className="relative my-2 w-3 shrink-0 rounded-full bg-brand-50/25">
      <div className="absolute bottom-4 top-4 left-1/2 w-px -translate-x-1/2 rounded-full bg-gradient-to-b from-brand-400/45 via-accent-400/35 to-transparent" />
    </div>
  )
}
