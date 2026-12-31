import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockSendCommandWithResult = vi.fn();
const mockSendCommand = vi.fn();
const mockConnect = vi.fn();
const mockOpenDoc = vi.fn();
const mockSaveDoc = vi.fn();
const mockReadImageBase64 = vi.fn();

const mockCad = {
  connected: false,
  connect: mockConnect,
  sendCommandWithResult: mockSendCommandWithResult,
  sendCommand: mockSendCommand,
  openDoc: mockOpenDoc,
  saveDoc: mockSaveDoc,
  readImageBase64: mockReadImageBase64,
};

vi.mock('../src/cad.js', () => ({
  cad: mockCad,
  resolveCadConnection: () => mockCad,
}));

vi.mock('../src/logger.js', () => ({
  log: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
  debug: vi.fn(),
  closeLog: vi.fn(),
}));

const {
  openDwg,
  saveDwg,
  exportPdf,
  exportBmp,
  closeDwg,
} = await import('../src/handlers/file-handlers.js');

describe('file-handlers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCad.connected = false;
  });

  describe('openDwg', () => {
    it('returns error when CAD not connected', async () => {
      mockConnect.mockResolvedValue(false);
      const result = await openDwg('C:\\test.dwg');
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('未连接');
    });

    it('opens file successfully', async () => {
      mockCad.connected = true;
      mockOpenDoc.mockResolvedValue({ success: true, name: 'C:\\Projects\\test.dwg' });
      const result = await openDwg('C:\\Projects\\test.dwg');
      expect(result.content[0].text).toContain('已打开');
      expect(mockOpenDoc).toHaveBeenCalledWith('C:\\Projects\\test.dwg');
    });

    it('returns error when file not found', async () => {
      mockCad.connected = true;
      mockOpenDoc.mockResolvedValue({ success: false, error: 'File not found: C:\\nonexistent.dwg' });
      const result = await openDwg('C:\\nonexistent.dwg');
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('不存在');
    });


  });

  describe('saveDwg', () => {
    it('returns error when CAD not connected', async () => {
      mockConnect.mockResolvedValue(false);
      const result = await saveDwg();
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('未连接');
    });

    it('saves current file', async () => {
      mockCad.connected = true;
      mockSaveDoc.mockResolvedValue({ success: true });
      const result = await saveDwg();
      expect(result.content[0].text).toContain('已保存');
    });

    it('saves as new file', async () => {
      mockCad.connected = true;
      mockSaveDoc.mockResolvedValue({ success: true });
      const result = await saveDwg('C:\\Projects\\new.dwg');
      expect(result.content[0].text).toContain('已保存为');
    });

    it('handles save failure', async () => {
      mockCad.connected = true;
      mockSaveDoc.mockResolvedValue({ success: false, error: 'FAILED' });
      const result = await saveDwg();
      expect(result.isError).toBe(true);
    });
  });

  describe('exportPdf', () => {
    it('returns error when CAD not connected', async () => {
      mockConnect.mockResolvedValue(false);
      const result = await exportPdf('C:\\output.pdf');
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('未连接');
    });

    it('exports to PDF successfully', async () => {
      mockCad.connected = true;
      mockSendCommandWithResult.mockResolvedValue('"EXPORTED"');
      const result = await exportPdf('C:\\output.pdf');
      expect(result.content[0].text).toContain('已导出');
    });

    it('exports to specific layout', async () => {
      mockCad.connected = true;
      mockSendCommandWithResult.mockResolvedValue('"EXPORTED"');
      const result = await exportPdf('C:\\output.pdf', 'Layout1');
      expect(mockSendCommandWithResult).toHaveBeenCalled();
    });

    it('handles export failure', async () => {
      mockCad.connected = true;
      mockSendCommandWithResult.mockResolvedValue('"FAILED"');
      const result = await exportPdf('C:\\output.pdf');
      expect(result.isError).toBe(true);
    });
  });

  describe('exportBmp', () => {
    it('returns error when CAD not connected', async () => {
      mockConnect.mockResolvedValue(false);
      const result = await exportBmp('C:\\output.bmp');
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('未连接');
    });

    it('falls back to text-only when returnBase64=false', async () => {
      mockCad.connected = true;
      mockSendCommandWithResult.mockResolvedValue('"OK"');
      const result = await exportBmp('C:\\output.bmp', false);
      expect(mockSendCommandWithResult).toHaveBeenCalledWith(expect.stringContaining('_.BMPOUT'));
      expect(mockSendCommandWithResult.mock.calls[0][0]).toContain('"FILEDIA" 0');
      expect(mockSendCommandWithResult.mock.calls[0][0]).not.toContain('SAVEIMG');
      expect(mockReadImageBase64).not.toHaveBeenCalled();
      expect(result.content).toHaveLength(1);
      expect(result.content[0].text).toContain('已导出 BMP');
      expect(result.structuredContent).toMatchObject({
        outputPath: 'C:\\output.bmp',
        embedded: false,
      });
      expect(result.isError).toBeUndefined();
    });

    it('skips embedding for non-.bmp paths', async () => {
      mockCad.connected = true;
      mockSendCommandWithResult.mockResolvedValue('"OK"');
      const result = await exportBmp('C:\\output');
      expect(mockReadImageBase64).not.toHaveBeenCalled();
      expect(result.structuredContent.embedded).toBe(false);
      expect(result.structuredContent.note).toContain('.bmp');
    });

    it('uses a CAD-side temp file when outputPath is omitted', async () => {
      mockCad.connected = true;
      mockSendCommandWithResult.mockResolvedValue('"OK"');
      mockReadImageBase64.mockResolvedValue({
        base64: 'iVBORw0KGgo=',
        mimeType: 'image/png',
        size: 10,
        sourceSize: 20,
        converted: true,
      });

      const result = await exportBmp();

      expect(result.structuredContent.outputPath).toMatch(/atlisp-screenshot-\d+\.bmp$/);
      expect(result.structuredContent.persisted).toBe(false);
      expect(mockReadImageBase64).toHaveBeenCalledWith(
        result.structuredContent.outputPath,
        { deleteAfterRead: true },
      );
      expect(result.content.find((c) => c.type === 'image')).toBeTruthy();
    });

    it('keeps the auto temp file when returnBase64=false', async () => {
      mockCad.connected = true;
      mockSendCommandWithResult.mockResolvedValue('"OK"');
      const result = await exportBmp(null, false);
      expect(result.structuredContent.persisted).toBe(true);
      expect(mockReadImageBase64).not.toHaveBeenCalled();
      expect(result.content[0].text).toMatch(/atlisp-screenshot-\d+\.bmp/);
    });

    it('embeds the screenshot as an image content block', async () => {
      mockCad.connected = true;
      mockSendCommandWithResult.mockResolvedValue('"OK"');
      mockReadImageBase64.mockResolvedValue({
        base64: 'iVBORw0KGgo=',
        mimeType: 'image/png',
        size: 1234,
        sourceSize: 6553600,
        converted: true,
      });

      const result = await exportBmp('C:\\output.bmp');

      const lisp = mockSendCommandWithResult.mock.calls[0][0];
      expect(lisp).toContain('(command "_.BMPOUT" "C:\\\\output.bmp" "")');
      expect(lisp).not.toContain('SAVEIMG');
      expect(mockReadImageBase64).toHaveBeenCalledWith('C:\\output.bmp', { deleteAfterRead: false });
      const image = result.content.find((c) => c.type === 'image');
      expect(image).toEqual({ type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' });
      expect(result.structuredContent).toMatchObject({
        outputPath: 'C:\\output.bmp',
        embedded: true,
        mimeType: 'image/png',
        size: 1234,
        bmpSize: 6553600,
      });
      expect(result.isError).toBeUndefined();
    });

    it('keeps the export result when reading the image fails', async () => {
      mockCad.connected = true;
      mockSendCommandWithResult.mockResolvedValue('"OK"');
      mockReadImageBase64.mockRejectedValue(
        Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' }),
      );

      const result = await exportBmp('C:\\output.bmp');

      expect(result.isError).toBeUndefined();
      expect(result.content).toHaveLength(1);
      expect(result.content[0].text).toContain('图片未内嵌');
      expect(result.content[0].text).toContain('不支持 BMPOUT');
      expect(result.structuredContent).toMatchObject({ embedded: false });
      expect(result.structuredContent.note).toContain('ENOENT');
    });

    it('does not retry when the image exceeds the transfer limit', async () => {
      mockCad.connected = true;
      mockSendCommandWithResult.mockResolvedValue('"OK"');
      const err = Object.assign(new Error('超过单次回传上限'), { code: 'FILE_TOO_LARGE' });
      mockReadImageBase64.mockRejectedValue(err);

      const result = await exportBmp('C:\\output.bmp');

      expect(mockReadImageBase64).toHaveBeenCalledTimes(1);
      expect(result.structuredContent.embedded).toBe(false);
      expect(result.structuredContent.note).toContain('上限');
    });

    it('returns an error when BMPOUT fails', async () => {
      mockCad.connected = true;
      mockSendCommandWithResult.mockRejectedValue(new Error('命令被取消'));
      const result = await exportBmp('C:\\output.bmp');
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('命令被取消');
      expect(mockReadImageBase64).not.toHaveBeenCalled();
    });

    it('returns an error when BMPOUT reports no output file', async () => {
      mockCad.connected = true;
      mockSendCommandWithResult.mockResolvedValue('"NOFILE"');
      const result = await exportBmp('C:\\output.bmp');
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('未找到导出文件');
      expect(result.content[0].text).toContain('BMPOUT');
      expect(mockReadImageBase64).not.toHaveBeenCalled();
    });
  });

  describe('closeDwg', () => {
    it('returns error when CAD not connected', async () => {
      mockConnect.mockResolvedValue(false);
      const result = await closeDwg();
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('未连接');
    });

    it('closes without saving', async () => {
      mockCad.connected = true;
      mockSendCommandWithResult.mockResolvedValue('"CLOSED"');
      const result = await closeDwg(false);
      expect(result.content[0].text).toContain('已关闭');
    });

    it('closes with saving', async () => {
      mockCad.connected = true;
      mockSendCommandWithResult.mockResolvedValue('"CLOSED"');
      const result = await closeDwg(true);
      expect(mockSendCommandWithResult).toHaveBeenCalled();
    });
  });
});