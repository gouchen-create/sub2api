export default {
  pareto: {
    title: 'Price vs Intelligence',
    subtitle: '{count} models on sale · index updated {date}',
    backToPlaza: 'Back to model plaza',
    view: {
      all: 'All',
      official: 'Official price',
      site: 'Our price'
    },
    axis: {
      price: 'Price (USD / 1M tokens, input + output)',
      index: 'Intelligence index',
      group: 'Group'
    },
    legend: {
      official: 'Official price',
      site: 'Our price',
      frontierOfficial: 'Official frontier',
      frontierSite: 'Our frontier'
    },
    spotlight: {
      best: 'Best on the frontier',
      bestNote: 'Intelligence index {index}',
      value: 'Cheapest strong tier',
      valueNote: 'Index {index} · {price} per 1M tokens',
      saving: 'Gap to official',
      savingNote: 'Our price is {pct}% of official'
    },
    list: {
      title: 'Sorted by intelligence index',
      subtitle: 'Index / our price',
      empty: 'Nothing to rank yet'
    },
    state: {
      loading: 'Loading model prices…',
      error: 'Failed to load model prices, please retry',
      retry: 'Retry',
      empty: 'Nothing to plot (missing index or price)'
    },
    note: {
      source: 'Prices come from the model plaza (already includes group rates); official prices come from the LiteLLM catalogue; intelligence index comes from the Artificial Analysis snapshot.',
      missingPrice: '{count} models are billed per request (image/video) and have no comparable price axis',
      missingIndex: '{count} models on sale have no intelligence index yet',
      missingList: 'Show list'
    }
  }
}
