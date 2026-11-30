import { registeredStory, requiresStoryImage, storyPath } from '../../../convex/stories/registry'
import { MobileAsk } from '../ask/mobile-ask'
import {
  ArrowLeftIcon,
  ArrowUpRightIcon,
  MessageCircleIcon,
} from 'lucide-react'
import { PageLoading } from '../resident-blueprint/resident-loading'
import { useEffect, useId, useState } from 'react'
import type { ReactNode } from 'react'
import { Sheet } from '../discovery/sheet'
import { Link } from '@tanstack/react-router'
import { ResidentSectionBoundary } from '../resident-blueprint/resident-recovery'
import { SourceActions } from '../evidence/source-actions'
import { recordCivicEvent } from '../analytics/product-analytics'
import { formatDate } from '../discovery/format'
import { localDay } from '../discovery/live-publications'
import { Button } from '../../components/ui/button'
import { ShareButton } from '../discovery/share'
import { FollowAction } from '../following/follow-action'
import { ReportProblem } from '../evidence/evidence-blocks'
import { useStory, useFeaturedStories } from './story-page.data'
import type { PublicStory } from './story-page.data'
import { storyReviewNote } from './review-note'
import './stories.css'

function StoryImage({
  media,
  compact = false,
}: {
  media: PublicStory['media']
  compact?: boolean
}) {
  const [failed, setFailed] = useState(false)
  if (!media || failed)
    return (
      <p className="pp-story-image-fallback">
        Image unavailable. The official evidence remains below.
      </p>
    )
  return (
    <figure className={compact ? 'pp-story-image compact' : 'pp-story-image'}>
      <img
        src={media.url}
        alt={media.alt}
        width={media.width}
        height={media.height}
        loading={compact ? 'lazy' : 'eager'}
        onError={() => setFailed(true)}
      />
    </figure>
  )
}

export function FeaturedStories({
  mainHeading = false,
  action,
  children,
}: {
  children?: ReactNode
  mainHeading?: boolean
  action?: ReactNode
}) {
  return (
    <ResidentSectionBoundary
      label="Featured stories"
      resetKey="featured-stories"
    >
      <FeaturedStoriesContent mainHeading={mainHeading} action={action}>
        {children}
      </FeaturedStoriesContent>
    </ResidentSectionBoundary>
  )
}

function FeaturedStoriesContent({
  mainHeading,
  action,
  children,
}: {
  children?: ReactNode
  mainHeading: boolean
  action?: ReactNode
}) {
  const Heading = mainHeading ? 'h1' : 'h2'
  const stories = useFeaturedStories()
  return (
    <section
      id="stories"
      className="pp-stories"
      aria-labelledby="stories-title"
    >
      <header className="pp-stories-intro">
        <Heading id="stories-title" tabIndex={mainHeading ? -1 : undefined}>
          Across Louisiana
        </Heading>
        <p>Projects and utility decisions, explained through official records.</p>
        {action}
      </header>
      {stories === undefined ? (
        <PageLoading />
      ) : !stories.length ? (
        <p className="pp-empty">
          Featured stories are under review. Browse published local decisions
          below.
        </p>
      ) : (
        <div className="pp-story-grid">
          {stories.map((story) => (
            <article
              key={story.id}
              className={
                story.rank === 0 ? 'pp-story-card lead' : 'pp-story-card'
              }
            >
              <StoryImage key={story.media?.url} media={story.media} compact />
              <div className="pp-story-copy">
                <p className="pp-story-place">{story.geography.join(' · ')}</p>
                <h3>
                  <Link
                    to="/stories/$storySlug"
                    params={{ storySlug: story.slug }}
                  >
                    {story.payload.title.text}
                  </Link>
                </h3>
                <p className="pp-story-summary">{story.payload.summary.text}</p>
                <p className="pp-story-meta">
                  Reviewed through {story.reviewedThrough}
                </p>
                {story.mode === 'limited' ? (
                  <p className="pp-story-limit">
                    Some questions remain unanswered.
                  </p>
                ) : null}
                <Link
                  className="pp-story-read"
                  to="/stories/$storySlug"
                  params={{ storySlug: story.slug }}
                  aria-label={`Read story: ${story.payload.title.text}`}
                >
                  Read story <ArrowUpRightIcon aria-hidden="true" />
                </Link>
              </div>
            </article>
          ))}
          {children}
        </div>
      )}
    </section>
  )
}

export function StoryPage({ slug }: { slug: string }) {
  const [selectedSource, setSelectedSource] = useState<{
    index: number
    evidence: PublicStory['evidence'][number]
  } | null>(null)
  const [sourceOpen, setSourceOpen] = useState(false)
  const [sourceTrigger, setSourceTrigger] = useState<string | null>(null)
  useEffect(() => {
    setSourceOpen(false)
    setSelectedSource(null)
  }, [slug])
  const result = useStory(slug)
  if (result === undefined)
    return (
      <main className="pp-page" id="resident-main">
        <PageLoading />
      </main>
    )
  if (!result.story)
    return (
      <main className="pp-page pp-recovery" id="resident-main">
        <h1>
          {result.state === 'withdrawn'
            ? 'Story withdrawn'
            : 'Story unavailable'}
        </h1>
        <p>{result.reason}</p>
        <Button render={<Link to="/" />} size="touch">
          Return to Home
        </Button>
      </main>
    )
  const story = result.story
  const measure = registeredStory(story.slug)?.kind === 'ballot_measure'
  const parishStory = story.slug === 'beaver-lake-rapides'
  const selectedEvidence = selectedSource?.evidence
  const selectSource = (index: number, triggerId: string) => {
    setSelectedSource({ index, evidence: story.evidence[index] })
    setSourceTrigger(triggerId)
    setSourceOpen(true)
    recordCivicEvent('evidence_opened')
  }
  return (
    <main className="pp-page pp-story-detail" id="resident-main">
      <MobileAsk
        key={story.slug}
        scopeKey={`story:${story.slug}`}
        returnTo={storyPath(story.slug)}
      />

      <Link className="pp-story-back" to={parishStory ? "/explore" : measure ? "/ballot" : "/"} search={parishStory ? { place: 'Rapides Parish' } : undefined}>
        <ArrowLeftIcon aria-hidden="true" /> {parishStory ? "Rapides Parish" : measure ? "All ballot measures" : "All featured stories"}
      </Link>
      <header className="pp-story-head">
        <p className="pp-story-place">{story.geography.join(' · ')}</p>
        <h1>{story.payload.title.text}</h1>
        <Statement
          onSelect={selectSource}
          statement={story.payload.summary}
          story={story}
        />
        <p className="pp-story-meta">
          {storyReviewNote(
            story.reviewedThrough,
            story.nextReviewAt,
            localDay(),
          )}{' '}
          {story.mode === 'limited' ? 'Some questions remain unanswered.' : ''}
        </p>
        <div className="pp-story-actions">
          <Button
            render={
              <Link
                to="/ask"
                search={{
                  scope: 'story',
                  story: story.slug,
                  returnTo: storyPath(story.slug),
                }}
              />
            }
            size="touch"
          >
            <MessageCircleIcon aria-hidden="true" /> {measure ? "Ask about this measure" : "Ask about this story"}
          </Button>
          <FollowAction
            available
            live
            label={measure ? "Follow this measure" : "Follow this story"}
            target={{
              kind: 'Story',
              key: story.slug,
              title: story.payload.title.text,
              detail: story.geography.join(' · '),
            }}
          />
          <ShareButton
            path={storyPath(story.slug)}
            title={story.payload.title.text}
          />
        </div>
      </header>
      {requiresStoryImage(story.slug) || story.media ? <StoryImage key={story.media?.url} media={story.media} /> : null}
      <nav className="pp-story-jump" aria-label="In this story">
        <a href="#story-timeline">Timeline</a>
        <a href="#story-next-action">Next action</a>
        <a href="#story-unknowns">What remains unknown</a>
        <a href="#story-evidence">Official evidence</a>
      </nav>
      {story.payload.sections.map((section, i) => (
        <section key={i}>
          <h2>{section.heading}</h2>
          {section.statements.map((statement, j) => (
            <Statement
              onSelect={selectSource}
              key={j}
              statement={statement}
              story={story}
            />
          ))}
        </section>
      ))}
      <section id="story-timeline">
        <h2>Timeline</h2>
        {story.payload.timeline.length ? (
          <ol className="pp-story-timeline">
            {story.payload.timeline.map((event, i) => (
              <li key={i}>
                <p>{event.date ? formatDate(event.date) : 'Date not stated'}</p>
                <Statement
                  onSelect={selectSource}
                  statement={event.statement}
                  story={story}
                />
              </li>
            ))}
          </ol>
        ) : (
          <p>The accepted evidence does not establish a dated sequence.</p>
        )}
      </section>
      <section id="story-next-action" className="pp-story-callout">
        <h2>Next documented action</h2>
        {story.payload.nextAction ? (
          <Statement
            onSelect={selectSource}
            statement={story.payload.nextAction}
            story={story}
          />
        ) : (
          <p>
            No separate next action is listed here. Check the timeline above for
            documented dates.
          </p>
        )}
        <FollowAction available live label={measure ? 'Follow this measure' : 'Follow this story'}
          target={{ kind: 'Story', key: story.slug, title: story.payload.title.text, detail: story.geography.join(' · ') }} />
      </section>
      <section id="story-unknowns" className="pp-story-unknowns">
        <h2>What remains unknown</h2>
        {story.payload.limitations.length ? (
          <ul>
            {story.payload.limitations.map((gap, i) => (
              <li key={i}>{gap}</li>
            ))}
          </ul>
        ) : (
          <p>
            This story covers only the official evidence listed below. It is not
            complete coverage of every permit or government body.
          </p>
        )}
      </section>
      <section id="story-evidence">
        <h2>Official evidence</h2>
        <div className="pp-story-source-list">
          {story.evidence.map((source, i) => (
            <StorySourceButton
              key={source.key}
              index={i}
              onSelect={selectSource}
              inventory
            >
              Source {i + 1}
              {source.page ? `, page ${source.page}` : ''}
              {source.section ? `, ${source.section}` : ''}
            </StorySourceButton>
          ))}
        </div>
      </section>
      {story.relatedRecords.length ? (
        <section>
          <h2>Related local records</h2>
          <ul>
            {story.relatedRecords.map((record) => (
              <li key={record.key}>
                <Link
                  to="/decisions/$recordKey"
                  params={{ recordKey: record.key }}
                >
                  {record.title}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <ReportProblem available recordUrl={storyPath(story.slug)} />
      <Sheet
        className="ev-sheet"
        open={sourceOpen}
        onOpenChange={setSourceOpen}
        title="Official source"
        size="tall"
        triggerId={sourceTrigger}
        footer={selectedEvidence ? (
          <SourceActions officialUrl={selectedEvidence.officialUrl} snapshotUrl={selectedEvidence.snapshotUrl ?? null} onOfficialOpen={() => recordCivicEvent('official_source_opened')} />
        ) : undefined}
      >
        {selectedEvidence ? (
          <div className="ev-viewer">
            <p className="ev-viewer-meta">
              Source {selectedSource.index + 1}
              {selectedEvidence.page ? ` · Page ${selectedEvidence.page}` : ''}
            </p>
            {selectedEvidence.section ? (
              <h3 className="ev-viewer-title">{selectedEvidence.section}</h3>
            ) : null}
            <blockquote className="ev-quote">
              {selectedEvidence.excerpt}
            </blockquote>
          </div>
        ) : null}
      </Sheet>
    </main>
  )
}

function Statement({
  onSelect,
  statement,
  story,
}: {
  onSelect: (index: number, triggerId: string) => void
  statement: { text: string; evidenceKeys: string[] }
  story: PublicStory
}) {
  return (
    <p>
      {statement.text}{' '}
      {statement.evidenceKeys.map((key) => {
        const index = story.evidence.findIndex((source) => source.key === key)
        return index >= 0 ? (
          <StorySourceButton key={key} index={index} onSelect={onSelect} />
        ) : null
      })}
    </p>
  )
}

function StorySourceButton({
  index,
  onSelect,
  inventory = false,
  children,
}: {
  index: number
  onSelect: (index: number, triggerId: string) => void
  inventory?: boolean
  children?: React.ReactNode
}) {
  const id = useId()
  return (
    <button
      type="button"
      id={id}
      aria-label={inventory ? undefined : `Inspect source ${index + 1}`}
      aria-haspopup="dialog"
      className={
        inventory
          ? 'pp-story-source-row'
          : 'pp-story-citation pp-source-control'
      }
      onClick={() => onSelect(index, id)}
    >
      {children ?? `[${index + 1}]`}
    </button>
  )
}
