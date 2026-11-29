import { Link } from 'react-router';
import { Card, EmptyState, Button } from '../components/ui/index.jsx';

export default function NotFoundPage() {
  return (
    <Card>
      <EmptyState
        title="Page not found"
        description="The page you're looking for doesn't exist."
        action={
          <Link to="/">
            <Button variant="secondary">Back to dashboard</Button>
          </Link>
        }
      />
    </Card>
  );
}
