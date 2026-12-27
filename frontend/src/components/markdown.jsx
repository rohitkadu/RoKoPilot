import { Check, Copy } from 'lucide-react'
import { useState } from 'react'

function CodeBlock({ lang, code }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="my-2 overflow-hidden rounded-lg border border-neutral-800 bg-neutral-950 text-neutral-100">
      <div className="flex items-center justify-between border-b border-neutral-800 px-3 py-1 text-[10px] text-neutral-400">
        <span>{lang || 'code'}</span>
        <button
          type="button"
          onClick={() => {
            navigator.clipboard?.writeText(code)
            setCopied(true)
            setTimeout(() => setCopied(false), 1500)
          }}
          className="inline-flex items-center gap-1 hover:text-white"
        >
          {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="overflow-x-auto p-3 font-mono text-xs leading-relaxed">{code}</pre>
    </div>
  )
}

function renderInline(text) {
  // Split inline code, bold, italic, and bracketed source glyphs like 【1†source】
  const tokenRe =
    /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|【\d+†[^】]+】|\[[^\]]+\]\(https?:\/\/[^)]+\))/g
  const parts = text.split(tokenRe)
  return parts.map((part, i) => {
    if (part.startsWith('`') && part.endsWith('`')) {
      return (
        <code
          key={i}
          className="rounded bg-neutral-200/70 px-1 py-0.5 font-mono text-[12px] text-neutral-900"
        >
          {part.slice(1, -1)}
        </code>
      )
    }
    if (part.startsWith('**') && part.endsWith('**')) {
      return (
        <strong key={i} className="font-semibold text-neutral-950">
          {part.slice(2, -2)}
        </strong>
      )
    }
    if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
      return (
        <em key={i} className="italic">
          {part.slice(1, -1)}
        </em>
      )
    }
    if (part.startsWith('【') && part.endsWith('】')) {
      const num = part.match(/【(\d+)/)?.[1]
      return (
        <span
          key={i}
          className="ml-0.5 inline-flex items-center rounded bg-blue-100 px-1 py-0.2 align-middle text-[10px] font-medium text-blue-800"
        >
          [{num}]
        </span>
      )
    }
    const linkMatch = part.match(/^\[([^\]]+)\]\((https?:\/\/[^)]+)\)$/)
    if (linkMatch) {
      return (
        <a
          key={i}
          href={linkMatch[2]}
          target="_blank"
          rel="noreferrer"
          className="text-blue-700 underline underline-offset-2 hover:text-blue-900"
        >
          {linkMatch[1]}
        </a>
      )
    }
    return part
  })
}

function parseBlocks(text) {
  const blocks = []
  const lines = (text || '').replace(/\r\n/g, '\n').split('\n')
  let i = 0

  while (i < lines.length) {
    const line = lines[i]

    // Fenced code block
    if (line.trim().startsWith('```')) {
      const lang = line.trim().slice(3).trim()
      const codeLines = []
      i += 1
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i])
        i += 1
      }
      i += 1
      blocks.push({ type: 'code', lang, code: codeLines.join('\n') })
      continue
    }

    // Blank line
    if (!line.trim()) {
      i += 1
      continue
    }

    // Heading
    const headingMatch = line.match(/^(#{1,4})\s+(.*)$/)
    if (headingMatch) {
      blocks.push({
        type: 'heading',
        level: headingMatch[1].length,
        text: headingMatch[2],
      })
      i += 1
      continue
    }

    // Markdown table
    if (line.trim().startsWith('|') && i + 1 < lines.length && /^\s*\|[\s|:-]+\|\s*$/.test(lines[i + 1])) {
      const splitRow = (row) =>
        row
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((cell) => cell.trim())
      const headers = splitRow(line)
      i += 2
      const rows = []
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        rows.push(splitRow(lines[i]))
        i += 1
      }
      blocks.push({ type: 'table', headers, rows })
      continue
    }

    // Unordered list
    if (/^\s*[-*]\s+/.test(line)) {
      const items = []
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*]\s+/, ''))
        i += 1
      }
      blocks.push({ type: 'ul', items })
      continue
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items = []
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ''))
        i += 1
      }
      blocks.push({ type: 'ol', items })
      continue
    }

    // Paragraph
    const paraLines = [line]
    i += 1
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trim().startsWith('```') &&
      !lines[i].trim().startsWith('|') &&
      !/^#{1,4}\s+/.test(lines[i]) &&
      !/^\s*[-*]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i])
    ) {
      paraLines.push(lines[i])
      i += 1
    }
    blocks.push({ type: 'p', text: paraLines.join('\n') })
  }

  return blocks
}

export default function MarkdownContent({ content, isUser = false }) {
  if (isUser) {
    return <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{content}</p>
  }

  const blocks = parseBlocks(content)
  return (
    <div className="space-y-2.5 text-sm leading-relaxed text-neutral-800">
      {blocks.map((block, idx) => {
        if (block.type === 'code') {
          return <CodeBlock key={idx} lang={block.lang} code={block.code} />
        }
        if (block.type === 'heading') {
          const cls =
            block.level === 1
              ? 'text-base font-bold text-neutral-950 pt-1'
              : block.level === 2
                ? 'text-[15px] font-semibold text-neutral-950 pt-1'
                : 'text-sm font-semibold text-neutral-900 pt-0.5'
          return (
            <h3 key={idx} className={cls}>
              {renderInline(block.text)}
            </h3>
          )
        }
        if (block.type === 'table') {
          return (
            <div key={idx} className="my-2 overflow-x-auto rounded-lg border border-neutral-200 bg-white">
              <table className="w-full border-collapse text-left text-xs">
                <thead className="bg-neutral-100 text-neutral-700">
                  <tr>
                    {block.headers.map((h, hi) => (
                      <th key={hi} className="border-b border-neutral-200 px-3 py-2 font-semibold">
                        {renderInline(h)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-100">
                  {block.rows.map((row, ri) => (
                    <tr key={ri} className="hover:bg-neutral-50/70">
                      {row.map((cell, ci) => (
                        <td key={ci} className="px-3 py-2 align-top text-neutral-700">
                          {renderInline(cell)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        }
        if (block.type === 'ul') {
          return (
            <ul key={idx} className="list-disc space-y-1 pl-5">
              {block.items.map((item, ii) => (
                <li key={ii}>{renderInline(item)}</li>
              ))}
            </ul>
          )
        }
        if (block.type === 'ol') {
          return (
            <ol key={idx} className="list-decimal space-y-1 pl-5">
              {block.items.map((item, ii) => (
                <li key={ii}>{renderInline(item)}</li>
              ))}
            </ol>
          )
        }
        return (
          <p key={idx} className="whitespace-pre-wrap break-words">
            {renderInline(block.text)}
          </p>
        )
      })}
    </div>
  )
}
