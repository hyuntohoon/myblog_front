// FEAT-genre-subgenres Step 4 — Layout A: indented expandable outliner.
// Global layer = containment only. Opening a row reveals that node's EGO VIEW
// (definition + relationship diagram for sub-genres) inline. A sub-genre with
// multiple parents appears under each branch, flagged with a "shared" badge.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { GmDoc, GmNode } from './gm-model'
import { gmChildren, gmCount, gmNode, gmOtherParents, gmShare, gmShareLabel, gmTopList, gmTotal } from './gm-model'
import { Chevron, EgoBody, gmClamp, ResizeHandle, ShareBar, useStoredWidth } from './gm-shared'

interface RowCtx {
	doc: GmDoc
	total: number
	maxPct: number
	isOpen: (id: string) => boolean
	toggle: (id: string) => void
	onNavigate: (id: string) => void
}

// Walk the primary-parent chain up to the root — used to auto-open every
// ancestor of a deep-linked node (N-tier; was a single tier-1→parent hop).
function ancestorIds(doc: GmDoc, id: string): string[] {
	const out: string[] = []
	let node = gmNode(doc, id)
	let guard = 0
	while (node && node.tier > 0 && node.parents.length && guard < 12) {
		const pid = node.parents[0]
		out.push(pid)
		node = gmNode(doc, pid)
		guard++
	}
	return out
}

function TreeARow({ node, idx, depth, parentId, ctx }: { node: GmNode, idx: number, depth: number, parentId: string | null, ctx: RowCtx }) {
	const open = ctx.isOpen(node.id)
	const pct = gmShare(node.count, ctx.total)
	// N-tier (FEAT-genre-deepen): every node can expand its own children, not
	// just the top-level roots. Collapsed by default, so the 1k+ deep tree only
	// renders the branch you actually open.
	const kids = gmChildren(ctx.doc, node.id)
	const hasKids = kids.length > 0
	const others = depth >= 1 ? gmOtherParents(ctx.doc, node, parentId) : []
	const num = depth === 0 ? String(idx + 1).padStart(2, '0') : null

	function rowKey(e: React.KeyboardEvent) {
		if (e.key === 'Enter' || e.key === ' ') {
			e.preventDefault()
			ctx.toggle(node.id)
		}
	}

	return (
		<div className={`gm-a-item depth-${depth}${open ? ' open' : ''}`}>
			<div className="gm-a-row" data-gm-row={node.id} role="button" tabIndex={0} aria-expanded={open} onClick={() => ctx.toggle(node.id)} onKeyDown={rowKey}>
				<span className="gm-a-chevcol"><Chevron open={open} /></span>
				{num ?
					<span className="mono gm-a-num">{num}</span> :
					<span className="gm-a-childmark" aria-hidden="true">└</span>}

				<span className="gm-a-labelwrap">
					<span className={`gm-a-label${depth ? ' child' : ''}`}>{node.label}</span>
					{hasKids ?
						(
							<span className="gm-a-kidcount mono">
								{kids.length}
								{' '}
								하위
							</span>
						) :
						null}
					{others.length ?
						(
							<span className="gm-a-shared mono" title={`${others.map(o => o.label).join(', ')}에도 속함`}>
								{`${others.map(o => o.label).join(' · ')}에도 속함`}
							</span>
						) :
						null}
				</span>

				<span className="gm-a-meter"><ShareBar pct={pct} max={ctx.maxPct} accent={depth === 0} thin={depth > 0} /></span>
				<span className="gm-a-stats">
					<span className="mono gm-a-count">{gmCount(node.count)}</span>
					<span className="mono gm-a-share">{gmShareLabel(pct)}</span>
				</span>
			</div>

			{open ?
				(
					<div className="gm-a-expand">
						<div className="gm-a-body"><EgoBody doc={ctx.doc} node={node} onNavigate={ctx.onNavigate} /></div>
						{hasKids ?
							(
								<div className="gm-a-children">
									<div className="mono gm-a-children-head">하위 장르</div>
									{kids.map((c, ci) => (
										<TreeARow key={c.id} node={c} idx={ci} depth={depth + 1} parentId={node.id} ctx={ctx} />
									))}
								</div>
							) :
							null}
					</div>
				) :
				null}
		</div>
	)
}

/** `--page-width`: the outline fills the page frame until the reader narrows it. */
const FRAME_W = 1160

export default function TreeA({ doc, selId, onSelect, onNavigate }: { doc: GmDoc, selId: string | null, onSelect: (id: string) => void, onNavigate: (id: string) => void }) {
	const total = gmTotal(doc)
	const tops = gmTopList(doc)
	const maxPct = Math.max(...tops.map(g => gmShare(g.count, total)), 1)
	const [colW, setColW] = useStoredWidth('lfq-genremap-frame', FRAME_W)

	const [openIds, setOpenIds] = useState<Set<string>>(() => {
		const s = new Set<string>()
		if (selId) {
			s.add(selId)
			ancestorIds(doc, selId).forEach(p => s.add(p))
		}
		return s
	})
	// A row click selects the row as well. That selection must not reopen a row the
	// click just closed, so the effect below only follows selections made elsewhere.
	const clickedId = useRef<string | null>(null)
	useEffect(() => {
		if (!selId || selId === clickedId.current)
			return
		clickedId.current = null
		setOpenIds((s) => {
			const n = new Set(s)
			n.add(selId)
			ancestorIds(doc, selId).forEach(p => n.add(p))
			return n
		})
	}, [selId, doc])

	const isOpen = useCallback((id: string) => openIds.has(id), [openIds])
	const toggle = useCallback((id: string) => {
		setOpenIds((s) => {
			const n = new Set(s)
			if (n.has(id))
				n.delete(id)
			else
				n.add(id)
			return n
		})
		clickedId.current = id
		onSelect(id)
	}, [onSelect])

	const allOpen = tops.length > 0 && tops.every(g => openIds.has(g.id))
	const toggleAll = useCallback(() => {
		setOpenIds(allOpen ? new Set() : new Set(tops.map(g => g.id)))
	}, [allOpen, tops])

	const ctx: RowCtx = { doc, total, maxPct, isOpen, toggle, onNavigate }

	return (
		<div className="gm-a-col" style={{ maxWidth: colW }}>
			<div className="gm-a-toolrow">
				<span className="mono gm-a-toolhint">
					{`장르 ${tops.length} · 앨범 ${gmCount(total)}장`}
				</span>
				<button type="button" className="gm-a-expandall" onClick={toggleAll}>
					{allOpen ? '모두 접기' : '모두 펼치기'}
				</button>
			</div>
			<div className="gm-a-list">
				{tops.map((g, i) => (
					<TreeARow key={g.id} node={g} idx={i} depth={0} parentId={null} ctx={ctx} />
				))}
			</div>
			<ResizeHandle className="gm-a-resizer" getBase={() => colW} onResize={(b, dx) => setColW(gmClamp(b + dx, 560, FRAME_W))} />
		</div>
	)
}
