interface ContestProblemTitle {
  division: string
  year: number
  contestNumber: number
  problemNumber: number
}

export function parseOriginalProblemTitle(title: string): ContestProblemTitle | null {
  const match = /^([a-z][a-z0-9]*(?:_[a-z][a-z0-9]*)*)_(\d{4})_Contest_(\d+)_Problem_(\d+)$/i.exec(title.trim())
  if (!match) return null

  const [, division, yearText, contestText, problemText] = match
  const year = Number(yearText)
  const contestNumber = Number(contestText)
  const problemNumber = Number(problemText)
  if (![year, contestNumber, problemNumber].every((number) => Number.isSafeInteger(number) && number > 0)) return null

  return { division: division.replaceAll('_', ' '), year, contestNumber, problemNumber }
}

export function displayOriginalProblemTitle(title: string): string {
  const parts = parseOriginalProblemTitle(title)
  if (!parts) return title
  return `${parts.division} ${parts.year} · Contest ${parts.contestNumber} · Problem ${parts.problemNumber}`
}
