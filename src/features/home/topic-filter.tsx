import { useRef, useState } from 'react'

import type { ReceiptCategory } from '../../../convex/validators'
import { Sheet } from '../../components/sheet'
import { CATEGORY_LABELS } from '../../lib/labels'

export function TopicFilter({
  topics,
  available,
  apply,
  close,
}: {
  topics: Array<ReceiptCategory>
  available: Array<ReceiptCategory>
  apply: (topics: Array<ReceiptCategory>) => void
  close: () => void
}) {
  const [selected, setSelected] = useState(topics)
  const confirmed = useRef(false)
  const choices = [...new Set([...available, ...topics])]
  return (
    <Sheet
      title="Filter by topic"
      close={() => {
        close()
        if (confirmed.current) apply(selected)
      }}
    >
      {(dismiss) => (
        <>
          <div className="sheet-list">
            {choices.map((topic) => (
              <label className="cursor-pointer" key={topic}>
                {CATEGORY_LABELS[topic]}
                <input
                  type="checkbox"
                  className="size-5 shrink-0 accent-violet"
                  checked={selected.includes(topic)}
                  onChange={(event) =>
                    setSelected(
                      event.target.checked
                        ? [...selected, topic]
                        : selected.filter((t) => t !== topic),
                    )
                  }
                />
              </label>
            ))}
          </div>
          <div className="sheet-footer">
            <button
              className="paper-link disabled:opacity-45"
              disabled={!selected.length}
              onClick={() => setSelected([])}
            >
              Clear all
            </button>
            <button
              className="btn btn-primary"
              onClick={() => {
                confirmed.current = true
                dismiss()
              }}
            >
              Show receipts
            </button>
          </div>
        </>
      )}
    </Sheet>
  )
}
