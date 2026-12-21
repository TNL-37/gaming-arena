import { Component } from 'react';

export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error) {
    return {
      hasError: true,
      message: error?.message || 'An unexpected error occurred.',
    };
  }

  componentDidCatch(error, info) {
    console.error('ErrorBoundary caught an error:', error, info);
  }

  handleReload = () => {
    window.location.href = '/';
  };

  render() {
    if (this.state.hasError) {
      return (
        <main className="arena-container" style={{ maxWidth: '640px', padding: '48px 16px' }}>
          <div className="lock-card" style={{ borderColor: '#f43f5e', margin: '0 auto', textAlign: 'center' }}>
            <h2
              style={{
                fontFamily: 'var(--font-pixel)',
                fontSize: '14px',
                color: '#f43f5e',
                marginBottom: '14px',
              }}
            >
              SOMETHING WENT WRONG
            </h2>
            <p style={{ color: '#cbd5e1', fontSize: '19px', marginBottom: '20px', lineHeight: 1.4 }}>
              {this.state.message}
            </p>
            <button
              type="button"
              className="pixel-btn"
              style={{ '--card-color': '#22d3ee' }}
              onClick={this.handleReload}
            >
              BACK TO ARENA
            </button>
          </div>
        </main>
      );
    }

    return this.props.children;
  }
}