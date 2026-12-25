export default {
  intelligenceCheck: {
    title: 'Intelligence check',
    description: 'Runs the "pelican riding a bicycle" drawing task on an account to gauge the model\'s real capability.',
    subtitle: 'Every account with the intelligence check enabled runs the "pelican riding a bicycle" drawing task once and produces an animated single-file HTML artwork you can preview directly. The check only produces the artwork; whether it passes is decided by an admin review. There is one card per enabled account, showing that account\'s latest result.',
    refresh: 'Refresh',
    runAll: 'Re-run all',
    running: 'Running…',
    rerun: 'Re-run',
    empty: 'No accounts yet. Add one under Account Management first.',
    noEnabledAccounts: 'No account has the intelligence check enabled yet. Go to Account Management → edit an account → Intelligence check and switch it on.',
    previewNotice: 'The artwork is AI-generated. Its scripts run inside an isolated sandbox, so previewing is safe.',
    // "Source" is the model output read as plain text: copy and download hand back exactly the
    // bytes stored on the server, with no rewriting in between.
    source: {
      tabPreview: 'Preview',
      tabSource: 'Source',
      notice: 'Below is the HTML source exactly as the model returned it, shown as plain text and never executed. You can copy it or download it as an .html file.',
      copy: 'Copy',
      copied: 'Source copied to clipboard',
      copyFailed: 'Copy failed — select the source and copy it manually',
      download: 'Download .html',
      downloadFailed: 'Download failed, please try again'
    },
    accountLabel: 'Account {index}',
    // Admin-only 7-day vertical timeline (date on the left, line + dot in the middle,
    // that day's results on the right).
    timeline: {
      today: 'Today',
      emptyDay: 'No check run on this day',
      // Per-day total (2026-12-22): how many runs the API actually returned for that day,
      // and how many of them failed to execute (review rejections are not counted here).
      daySummary: '{total} runs today · {ok} ok · {failed} failed',
      weekdaySun: 'Sun',
      weekdayMon: 'Mon',
      weekdayTue: 'Tue',
      weekdayWed: 'Wed',
      weekdayThu: 'Thu',
      weekdayFri: 'Fri',
      weekdaySat: 'Sat'
    },
    badge: {
      pass: 'Passed',
      fail: 'Not passed',
      unknown: 'Pending review',
      runFailed: 'Run failed',
      running: 'Running',
      untested: 'Untested'
    },
    card: {
      noModel: 'No model recorded',
      accountMeta: '#{id} · {model}',
      accountMetaWithEffort: '#{id} · {model} · {effort}',
      publicMetaWithEffort: '{model} · effort {effort}',
      detail: '{latency} · {time}',
      noArtifact: 'No artwork yet',
      pendingThumbnail: 'Loading artwork…',
      generating: 'Generating artwork…',
      untestedHint: 'No check recorded yet',
      approve: 'Approve',
      reject: 'Reject',
      reviewHint: 'Pending review: inspect the artwork and decide',
      reviewed: 'Reviewed {time}',
      reviewedNoTime: 'Reviewed',
      accountMissing: 'Account #{id}',
      sourceBytes: '{bytes} bytes of code',
      // Failure reason (2026-12-12): the card used to show only a "Failed" badge,
      // so the actual upstream error was only visible in the database.
      errorPrefix: 'Failure reason: ',
      errorMore: ' (truncated, hover for the full text)',
      // Low-key corner marker on redo (channel-switched) artwork (2026-12-22).
      redoBadge: 'Recheck'
    },
    // "Redo" (redo on another channel) dialog (2026-12-22).
    // The text in this dialog is what gets pasted into the A6 blacklist reason field;
    // the platform never submits the blacklist itself.
    redo: {
      button: 'Redo',
      hint: 'Regenerate the same prompt on another channel and draft a blacklist reason (3-5 points)',
      unavailable: 'This run cannot be redone right now (still running, or not from today)',
      title: 'Redo: regenerate on another channel',
      from: 'From',
      to: 'To',
      model: '· model {model}',
      modelChanged: '· model {from} → {to}',
      // The admin picks the reason (2026-12-22).
      pickReason: 'Blacklist reason (pick one or more; edit below if needed)',
      reasonHint:
        'The text below is the blacklist reason to submit on A6, auto-summarised into 3-5 points from what happened so far. Edit it freely. Submitting here does not blacklist anything on A6: it only stores the reason and regenerates the artwork on another channel.',
      // A6's blacklist form requires at least 5 characters; shorter text is rejected.
      reasonTooShort: 'The ban reason needs at least {min} characters: the A6 blacklist form rejects anything shorter.',
      copy: 'Copy reason',
      copied: 'Reason copied',
      copyFailed: 'Copy failed: select the text and copy it manually',
      cancel: 'Cancel',
      submit: 'Redo on another channel',
      submitting: 'Submitting…',
      planFailed: 'Could not load the redo plan',
      submitFailed: 'Failed to submit the redo',
      submitted: 'Regenerating on channel "{channel}" — waiting for the artwork',
      // Auto redo after disabling a channel (2026-12-23).
      autoRedone: 'Automatically regenerated on channel #{account} (recheck copy) — waiting for the artwork.',
      autoRedoFailed: 'Could not switch to another channel automatically: {error}',
      // Line shown in the full-size preview: the card only carries three characters,
      // so explain here why this piece is not the first take.
      previewHint: ': this is not the first take — it was regenerated after a recheck. Reason recorded then:'
    },
    // Backend error_code → plain language. Unknown codes are shown as-is on purpose:
    // hiding them would throw away the only debugging clue.
    errorCode: {
      PELICAN_TIMEOUT: 'Upstream timed out',
      PELICAN_STREAM_INCOMPLETE: 'Upstream stream broke / returned an error',
      PELICAN_RESPONSE_TOO_LARGE: 'Artwork exceeded the size limit',
      PELICAN_UNSUPPORTED_ACCOUNT: 'This account does not support the check',
      PELICAN_NO_MODEL: 'No check model configured',
      PELICAN_NO_HTML: 'No artwork (missing or incomplete HTML)',
      PELICAN_INTERRUPTED: 'Check was interrupted'
    },
    reviewSubmitted: 'Review submitted: {verdict}',
    reviewSubmittedSynced: 'Review submitted: {verdict} (account status synced)',
    // 2026-12-22: a rejected run disables the upstream channel and auto-writes the ban reason.
    reviewBanned: 'Review submitted: {verdict} — channel #{account} disabled. Ban reason: {reason}',
    error: {
      load: 'Failed to load intelligence check data',
      trigger: 'Failed to queue the check',
      review: 'Failed to submit the review'
    }
  }
}
