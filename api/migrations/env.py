from alembic import context

import wanger.models  # noqa: F401
from wanger.db import Base, engine

with engine().connect() as c:
    context.configure(connection=c, target_metadata=Base.metadata, compare_type=True)
    with context.begin_transaction():
        context.run_migrations()
