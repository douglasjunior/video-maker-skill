import React from 'react';
import {AbsoluteFill, getRemotionEnvironment} from 'remotion';
import {colors, font} from '../theme';

/** Warnings in red — shown ONLY in the Studio, never in the rendered video. */
export const Warnings: React.FC<{title: string; warnings: string[]}> = ({title, warnings}) => {
  if (!getRemotionEnvironment().isStudio || warnings.length === 0) return null;
  return (
    <AbsoluteFill style={{pointerEvents: 'none', alignItems: 'flex-start', justifyContent: 'flex-start', padding: 24}}>
      <div
        style={{
          background: 'rgba(160,20,30,0.88)',
          border: `3px solid ${colors.alert}`,
          color: '#fff',
          fontFamily: font.text,
          fontWeight: 600,
          fontSize: 26,
          padding: '10px 16px',
          maxWidth: '62%',
          lineHeight: 1.3,
        }}
      >
        <div style={{fontWeight: 800}}>⚠ {title}</div>
        {warnings.map((w, i) => (
          <div key={i}>• {w}</div>
        ))}
      </div>
    </AbsoluteFill>
  );
};
