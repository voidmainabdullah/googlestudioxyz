import { NativeConnection, Worker } from '@temporalio/worker'
import { fileURLToPath } from 'node:url'
import * as activities from './activities.ts'
import { TASK_QUEUE } from './contracts.ts'

const env = (k: string, d?: string) => process.env[k] ?? d
const token = env('ZEDUE_SERVICE_TOKEN')
if (!token) throw new Error('ZEDUE_SERVICE_TOKEN is required')
activities.configure({ baseUrl: env('ZEDUE_BASE_URL', 'http://localhost:3000')!, token })

const connection = await NativeConnection.connect({ address: env('TEMPORAL_ADDRESS', 'localhost:7233'), ...(env('TEMPORAL_API_KEY') ? { tls: true, apiKey: env('TEMPORAL_API_KEY') } : {}) })
const worker = await Worker.create({ connection, namespace: env('TEMPORAL_NAMESPACE', 'default'), taskQueue: env('TEMPORAL_TASK_QUEUE', TASK_QUEUE)!, workflowsPath: fileURLToPath(new URL('./workflows.ts', import.meta.url)), activities })
console.log(`zedue temporal worker running on ${env('TEMPORAL_TASK_QUEUE', TASK_QUEUE)}`)
await worker.run()
