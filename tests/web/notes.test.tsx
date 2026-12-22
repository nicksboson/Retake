import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider, QueryClient } from '@tanstack/react-query';
import * as api from '@/lib/api-client';
import { Notes } from '@/features/review/Notes';
afterEach(() => {
  jest.restoreAllMocks();
});
it('captures zero once while typing and retains the editor on network failure', async () => {
  Object.defineProperty(crypto, 'randomUUID', {
    value: () => '0c998da5-6a33-4ebf-899b-8bb5abf90510',
  });
  const http = jest.spyOn(api, 'apiFetch').mockResolvedValue([]);
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  render(
    <QueryClientProvider client={new QueryClient()}>
      <video data-review-player />
      <Notes runId="r" videoId="v" findings={[]} seek={jest.fn()} />
    </QueryClientProvider>,
  );
  const video = document.querySelector('video')!;
  Object.defineProperty(video, 'readyState', { value: 2 });
  video.pause = jest.fn();
  fireEvent.keyDown(document.body, { key: 'n' });
  expect(video.pause).toHaveBeenCalledTimes(1);
  video.currentTime = 4;
  const input = screen.getByRole('textbox');
  fireEvent.change(input, { target: { value: 'Keep this' } });
  fireEvent.keyDown(input, { key: 'n' });
  expect(screen.getByLabelText(/Start/)).toHaveValue(0);
  http.mockRejectedValueOnce(new Error('Offline'));
  fireEvent.click(screen.getByText('Save note'));
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Offline'));
  expect(input).toHaveValue('Keep this');
});
