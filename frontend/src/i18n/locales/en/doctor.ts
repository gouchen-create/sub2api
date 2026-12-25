export default {
  modelDoctor: {
    title: 'Model Doctor',
    subtitle: 'Check the model behind an API and its protocol behaviour with your own API key; usage is billed normally',
    apiKey: 'API key',
    apiKeyPlaceholder: 'Paste your own sk- key',
    apiKeyHint: 'The key stays in this page memory only and is lost on refresh; requests go through this platform and are billed normally.',
    model: 'Model',
    modelPlaceholder: 'Pick a model to check',
    tabs: {
      fingerprint: 'Fingerprint',
      basic: 'Basic checks'
    },
    fingerprint: {
      desc: 'Ask the model to pick a list of numbers and compare the distribution with the reference bank to guess which model actually serves the API. Three prompts per run.',
      run: 'Run fingerprint',
      running: 'Running (about 1-3 minutes)…',
      bank: 'Reference bank: {time}',
      decision: 'Decision',
      decisionScored: 'Matched',
      decisionPartial: 'Partial match',
      decisionUnscorable: 'Unscorable',
      decisionNotModel: 'Likely not a model reply',
      prediction: 'Most likely: {model}',
      family: 'Family: {family}',
      probability: 'Confidence {value}%',
      candidates: 'Candidates',
      colModel: 'Model',
      colFamily: 'Family',
      colScore: 'Score',
      samples: 'Prompts used',
      colChallenge: 'Prompt',
      colNumbers: 'Numbers',
      colLatency: 'Latency',
      colTokens: 'Tokens',
      sampleError: 'This prompt failed',
      empty: 'No result yet'
    },
    basic: {
      desc: 'Nine checks against our own gateway: protocol, response shape, model echo, headers, streaming, output control, context memory, system prompt, tool calls.',
      run: 'Run checks',
      running: 'Running (about 20-60 seconds)…',
      summary: '{passed} passed · {warning} warnings · {failed} failed',
      empty: 'No result yet'
    },
    error: 'Failed: {message}'
  }
}
