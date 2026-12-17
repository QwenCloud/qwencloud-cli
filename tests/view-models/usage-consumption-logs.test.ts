import { describe, it, expect } from 'vitest';
import { buildConsumptionLogsViewModel } from '../../src/view-models/usage-consumption-logs.js';
import { makeMockApiClient } from '../helpers/api-client.js';
it('maps 0 and 200 to success, retains error, and preserves sub-second and missing durations', async () => {
  const data = await makeMockApiClient().getUsageConsumptionLogs({
    range: { from: 'a', to: 'b', timezone: 'Asia/Shanghai', startTime: 0, endTime: 1 },
  });
  data.items = [0, 200, 201, 400, 500].map((statusCode) => ({
    requestId: 'request',
    model: 'qwen-plus',
    createdAt: '2026-11-23T12:00:00+08:00',
    statusCode,
    durationMs: 50,
    firstOutputDurationMs: null,
    errorCode: 'ERROR_RETAINED',
    usage: [],
  }));
  const vm = buildConsumptionLogsViewModel(data);
  expect(vm.items.map((row) => row.statusColor)).toEqual(['green', 'green', 'red', 'red', 'red']);
  expect(vm.items[0]).toMatchObject({
    latencyDisplay: '0.05s',
    firstOutputDisplay: '-',
    errorCode: 'ERROR_RETAINED',
    usage: '-',
  });
});
describe('zero quantity display', () => {
  it('keeps decimal text and known units readable while hiding literal zero', async () => {
    const data = await makeMockApiClient().getUsageConsumptionLogs({
      range: { from: 'a', to: 'b', timezone: 'Asia/Shanghai', startTime: 0, endTime: 1 },
    });
    data.items = [
      {
        requestId: 'r',
        model: 'm',
        createdAt: '',
        statusCode: 0,
        durationMs: 0,
        firstOutputDurationMs: 0,
        errorCode: null,
        usage: [
          { metric: 'input_tokens', unit: 'tokens', value: 0 },
          { metric: 'cached_tokens', unit: 'tokens', value: '0' },
          { metric: 'output_tokens', unit: 'tokens', value: '0.00' },
          { metric: 'output_image_count', unit: '个数', value: 1 },
          { metric: 'input_image_count', unit: 'count', value: 2 },
          { metric: 'image_count', unit: '张', value: 3 },
          { metric: 'count', unit: '个数', value: 4 },
          { metric: 'duration', unit: '秒', value: '2.50' },
          { metric: 'characters', unit: '字符数', value: 34 },
          { metric: 'custom', unit: 'credits', value: 1 },
        ],
      },
    ];
    expect(buildConsumptionLogsViewModel(data).items[0].usage.split('\n')).toEqual([
      'Output tokens: 0.00 tokens',
      'Output images: 1',
      'Input images: 2',
      'Image count: 3',
      'API calls: 4',
      'Duration: 2.50 seconds',
      'Characters: 34 characters',
      'custom: 1 credits',
    ]);
  });
});
