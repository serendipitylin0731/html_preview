self.onmessage = ({ data }) => self.postMessage(data.reduce((total, n) => total + n, 0));
