export default {
  pareto: {
    title: 'Price vs Intelligence',
    subtitle: '{count} models on sale · index updated {date}',
    backToPlaza: 'Back to model plaza',
    view: {
      all: 'All',
      official: 'Official only',
      site: 'Our price only'
    },
    level: {
      top: 'Top level only',
      all: 'All levels'
    },
    metric: {
      task: 'Cost per task',
      token: 'Token price'
    },
    picker: {
      all: 'All models',
      selected: '{count} selected',
      selectAll: 'Select all',
      clearAll: 'Clear',
      search: 'Search models'
    },
    axis: {
      priceTask: 'Cost of one intelligence task (USD, log scale)',
      priceToken: 'Price (USD / 1M tokens, input + output)',
      index: 'Intelligence score',
      group: 'Group',
      level: 'Reasoning level'
    },
    legend: {
      official: 'Official',
      site: 'Ours',
      frontierOfficial: 'Official frontier',
      frontierSite: 'Our frontier'
    },
    spotlight: {
      best: 'Best on the frontier',
      bestNote: 'Score {index}, {diff} ahead of the runner-up',
      bestNoteTie: 'Score {index}, tied with the runner-up',
      daily: 'Daily driver',
      dailyNote: 'Score {index}, costs 1/{ratio} of the frontier',
      value: 'Best value',
      valueNote: '{score} points per dollar'
    },
    list: {
      title: 'TOP 15',
      subtitle: 'Score / {metric}',
      empty: 'Nothing to rank yet'
    },
    state: {
      loading: 'Loading model prices…',
      error: 'Failed to load model prices, please retry',
      retry: 'Retry',
      empty: 'Nothing to plot (missing index or price)'
    },
    note: {
      source: 'Prices come from the model plaza (group and personal rates included); official prices and reasoning levels come from the Artificial Analysis snapshot; our per-task cost is scaled proportionally.',
      missingPrice: '{count} models are billed per request (image/video) and have no comparable price axis',
      missingIndex: '{count} models on sale have no intelligence index yet',
      missingList: 'Show list'
    }
  }
}
