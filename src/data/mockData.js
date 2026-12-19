export const navItems = [
  { id: 'overview', label: 'Dashboard Overview', icon: '▦', group: 'Monitor' },
  { id: 'gauges', label: 'Performance Gauges', icon: '◴', group: 'Monitor' },
  { id: 'nodes', label: 'Node Telemetry', icon: '◉', group: 'Monitor' },
  { id: 'sync', label: 'Sync Queues', icon: '⌛', group: 'Monitor' },
  { id: 'analytics', label: 'Analytics', icon: '▥', group: 'Monitor' },
  { id: 'clusters', label: 'Storage Clusters', icon: '▤', group: 'Monitor' },
  { id: 'topology', label: 'Network Topology', icon: '⌘', group: 'Manage' },
  { id: 'runbooks', label: 'Runbooks & Flows', icon: '⑂', group: 'Manage' },
  { id: 'cost', label: 'Cost & Budget', icon: '$', group: 'Manage' },
  { id: 'backup', label: 'Backup & DR', icon: '⟳', group: 'Manage' },
  { id: 'query', label: 'Query Console', icon: '>_', group: 'Manage' },
  { id: 'settings', label: 'Server Settings', icon: '⚙', group: 'System' }
];

export const coins = [
  { symbol: 'BTC', name: 'Bitcoin', share: 48, color: '#f7931a', active: true, status: 'Streaming' },
  { symbol: 'ETH', name: 'Ethereum', share: 32, color: '#8298f5', active: true, status: 'Streaming' },
  { symbol: 'SOL', name: 'Solana', share: 10, color: '#24d6a1', active: true, status: 'Catching up' },
  { symbol: 'ADA', name: 'Cardano', share: 5, color: '#5da5f9', active: false, status: 'Paused' },
  { symbol: 'DOGE', name: 'Dogecoin', share: 3, color: '#d6b654', active: false, status: 'Paused' },
  { symbol: 'LTC', name: 'Litecoin', share: 2, color: '#91a8c4', active: true, status: 'Streaming' }
];

export const clusters = [
  { id: 'array-01', name: 'Primary array', type: 'RAID 5', mount: '/mnt/array1', filesystem: 'ext4', capacity: 2.5, used: 2.1, temperature: 41, drives: '4 × 2.5 TB SAS', health: 'Healthy' },
  { id: 'array-02', name: 'Replica array', type: 'RAID 5', mount: '/mnt/array2', filesystem: 'XFS', capacity: 2.5, used: 1.9, temperature: 39, drives: '4 × 2.5 TB SAS', health: 'Healthy' },
  { id: 'array-03', name: 'NVMe cache', type: 'Cache pool', mount: '/mnt/cache', filesystem: 'ZFS', capacity: 1, used: 0.8, temperature: 47, drives: '2 × 1 TB NVMe', health: 'Healthy' }
];

export const initialJobs = [
  { id: 1, coin: 'BTC', task: 'Snapshot sync', destination: 'Primary array', size: 420, progress: 86, speed: 412, status: 'active' },
  { id: 2, coin: 'ETH', task: 'State trie', destination: 'Replica array', size: 310, progress: 64, speed: 305, status: 'active' },
  { id: 3, coin: 'SOL', task: 'Ledger catch-up', destination: 'Primary array', size: 120, progress: 94, speed: 180, status: 'active' },
  { id: 4, coin: 'ADA', task: 'Block archive', destination: 'Cold archive', size: 260, progress: 12, speed: 0, status: 'paused' },
  { id: 5, coin: 'DOGE', task: 'Aux chain', destination: 'Replica array', size: 90, progress: 0, speed: 0, status: 'queued' },
  { id: 6, coin: 'LTC', task: 'Block archive', destination: 'Cold archive', size: 140, progress: 100, speed: 0, status: 'completed' }
];

export const nodes = Array.from({ length: 12 }, (_, i) => ({
  name: `node-${String(i + 1).padStart(2, '0')}`,
  role: ['Validator', 'Storage', 'Indexer', 'Cache'][i % 4],
  cpu: Math.round(28 + ((i * 17) % 55)),
  memory: Math.round(42 + ((i * 13) % 48)),
  disk: Math.round(22 + ((i * 19) % 66)),
  temperature: 38 + ((i * 7) % 18),
  status: i === 8 ? 'Maintenance' : 'Online'
}));
