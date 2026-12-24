// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { showChoiceDialog, showPromptDialog } from '../../src/components/modal';

describe('原生 DOM 模态对话框（不依赖 WKWebView 中被禁用的 window.confirm/prompt）', () => {
  it('选择对话框点击按钮后返回对应值并从 DOM 清理', async () => {
    const promise = showChoiceDialog({
      title: '未保存的更改',
      message: '文档有未保存修改',
      buttons: [
        { label: '保存', value: 'save', primary: true },
        { label: '不保存', value: 'discard' },
        { label: '取消', value: 'cancel' },
      ],
      escapeValue: 'cancel',
    });

    const backdrop = document.body.querySelector('.md-modal-backdrop') as HTMLElement;
    expect(backdrop).not.toBeNull();
    const buttons = Array.from(backdrop.querySelectorAll('button')) as HTMLButtonElement[];
    expect(buttons.map((b) => b.textContent)).toEqual(['保存', '不保存', '取消']);
    buttons[1]!.click();

    expect(await promise).toBe('discard');
    expect(document.body.querySelector('.md-modal-backdrop')).toBeNull();
  });

  it('Escape 返回 escapeValue，输入对话框回车返回编辑后的值、取消返回 null', async () => {
    const escPromise = showChoiceDialog({
      title: 't',
      buttons: [{ label: '好', value: 'ok' }],
      escapeValue: 'esc',
    });
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(await escPromise).toBe('esc');
    expect(document.body.querySelector('.md-modal-backdrop')).toBeNull();

    const inputPromise = showPromptDialog({
      title: '插入链接',
      initialValue: 'https://a.com',
      placeholder: 'https://…',
    });
    const input = document.querySelector('.md-modal-input') as HTMLInputElement;
    expect(input).not.toBeNull();
    expect(input.value).toBe('https://a.com');
    input.value = 'https://b.com';
    const confirmBtn = document.querySelector('.md-modal-btn-primary') as HTMLButtonElement;
    confirmBtn.click();
    expect(await inputPromise).toBe('https://b.com');
    expect(document.body.querySelector('.md-modal-backdrop')).toBeNull();

    const cancelPromise = showPromptDialog({ title: '链接', initialValue: 'x' });
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(await cancelPromise).toBeNull();
  });
});
