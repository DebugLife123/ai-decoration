import { useEffect, useState } from 'react';
import { sessionAuthorizationHeaders } from '../services/authSession';
import { endpoint } from '../services/designerPlans';

export default function Asset({
  path,
  alt,
  download,
}: {
  path: string;
  alt: string;
  download?: string;
}) {
  const [src, setSrc] = useState(''),
    [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let url = '';
    async function load() {
      try {
        const response = await fetch(endpoint + path, {
          headers: sessionAuthorizationHeaders(),
          signal: controller.signal,
        });
        if (!response.ok) throw new Error();
        const blob = await response.blob();
        if (!controller.signal.aborted) {
          url = URL.createObjectURL(blob);
          setSrc(url);
        }
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    }
    void load();
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [path]);
  if (!src)
    return (
      <small>
        {alt} · {failed ? '读取失败，请刷新页面' : '读取中'}
      </small>
    );
  return (
    <>
      <img className="dp-result" src={src} alt={alt} />
      {download && (
        <a className="dp-download" href={src} download={download}>
          下载当前图
        </a>
      )}
    </>
  );
}
