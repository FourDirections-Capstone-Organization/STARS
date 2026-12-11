import React, { useState, useRef, useEffect } from 'react';
import { ChevronDown, Check } from 'lucide-react';

export interface SubTab {
    key: string;
    label: string;
    icon?: React.ReactNode;
    badge?: number;
    testId?: string;
}

interface SubTabNavProps {
    tabs: SubTab[];
    activeTab: string;
    onTabChange: (key: string) => void;
    className?: string;
}

const MOBILE_QUERY = '(max-width: 768px)';

const getIsMobile = () =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia(MOBILE_QUERY).matches
        : false;

export default function SubTabNav({ tabs, activeTab, onTabChange, className = '' }: SubTabNavProps) {
    const [mobileOpen, setMobileOpen] = useState(false);
    const [isMobile, setIsMobile] = useState<boolean>(getIsMobile);
    const dropdownRef = useRef<HTMLDivElement | null>(null);

    const activeItem = tabs.find(t => t.key === activeTab) || tabs[0];

    useEffect(() => {
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
        const mql = window.matchMedia(MOBILE_QUERY);
        const onChange = (e: MediaQueryListEvent) => {
            setIsMobile(e.matches);
            if (!e.matches) setMobileOpen(false);
        };
        setIsMobile(mql.matches);
        if (typeof mql.addEventListener === 'function') {
            mql.addEventListener('change', onChange);
            return () => mql.removeEventListener('change', onChange);
        }
        mql.addListener(onChange);
        return () => mql.removeListener(onChange);
    }, []);

    useEffect(() => {
        if (!mobileOpen) return;
        const handleOutside = (e: MouseEvent) => {
            if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
                setMobileOpen(false);
            }
        };
        const handleKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setMobileOpen(false);
        };
        document.addEventListener('mousedown', handleOutside);
        document.addEventListener('keydown', handleKey);
        return () => {
            document.removeEventListener('mousedown', handleOutside);
            document.removeEventListener('keydown', handleKey);
        };
    }, [mobileOpen]);

    return (
        <div className={`rm2-subtab-wrapper ${className}`} ref={dropdownRef}>
            {!isMobile ? (
                /* Desktop / Tablet pill bar */
                <div className={`rm2-subtab-nav ${className}`}>
                    {tabs.map(tab => (
                        <button
                            key={tab.key}
                            type="button"
                            className={`rm2-subtab-btn${activeTab === tab.key ? ' rm2-subtab-btn--active' : ''}`}
                            onClick={() => onTabChange(tab.key)}
                            data-testid={tab.testId}
                        >
                            {tab.icon}
                            <span>{tab.label}</span>
                            {tab.badge !== undefined && tab.badge > 0 && (
                                <span className="rm2-subtab-badge">{tab.badge}</span>
                            )}
                        </button>
                    ))}
                </div>
            ) : (
                /* Mobile dropdown (<= 768px) */
                activeItem && (
                    <div className="rm2-subtab-mobile" style={{ display: 'block' }}>
                        <button
                            type="button"
                            className={`rm2-subtab-mobile-trigger${mobileOpen ? ' open' : ''}`}
                            onClick={() => setMobileOpen(prev => !prev)}
                            aria-haspopup="listbox"
                            aria-expanded={mobileOpen}
                        >
                            <span className="rm2-subtab-mobile-active">
                                {activeItem.icon}
                                <span className="rm2-subtab-mobile-label">{activeItem.label}</span>
                                {activeItem.badge !== undefined && activeItem.badge > 0 && (
                                    <span className="rm2-subtab-badge">{activeItem.badge}</span>
                                )}
                            </span>
                            <ChevronDown
                                size={16}
                                className={`rm2-subtab-mobile-chevron${mobileOpen ? ' rotated' : ''}`}
                            />
                        </button>

                        {mobileOpen && (
                            <div className="rm2-subtab-mobile-menu" role="listbox">
                                {tabs.map(tab => {
                                    const isActive = tab.key === activeTab;
                                    return (
                                        <button
                                            key={tab.key}
                                            type="button"
                                            role="option"
                                            aria-selected={isActive}
                                            className={`rm2-subtab-mobile-item${isActive ? ' active' : ''}`}
                                            onClick={() => {
                                                onTabChange(tab.key);
                                                setMobileOpen(false);
                                            }}
                                        >
                                            <span className="rm2-subtab-mobile-item-left">
                                                {tab.icon}
                                                <span>{tab.label}</span>
                                                {tab.badge !== undefined && tab.badge > 0 && (
                                                    <span className="rm2-subtab-badge">{tab.badge}</span>
                                                )}
                                            </span>
                                            {isActive && <Check size={14} className="rm2-subtab-mobile-check" />}
                                        </button>
                                    );
                                })}
                            </div>
                        )}
                    </div>
                )
            )}
        </div>
    );
}
