import { CREDENTIALS, LOG_FORMAT, NODE_ENV, ORIGIN, PORT } from '@config';
import { connect, set } from 'mongoose';
import { logger, stream, createLogger } from '@utils/logger';
import { Routes } from '@interfaces/routes.interface';
import bodyParser from 'body-parser';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import { dbConnection } from '@databases';
import errorMiddleware from '@middlewares/error.middleware';
import express from 'express';
import helmet from 'helmet';
import hpp from 'hpp';
import morgan from 'morgan';
import path from 'path';
import passportMiddleware from '@middlewares/passport.middleware';
import { migrateStoredCredentials } from '@/services/credentialMigration.services';

const mongooseLogger = createLogger('Mongoose')

class App {
  public app: express.Application;
  public env: string;
  public port: string | number;

  constructor(routes: Routes[]) {
    this.app = express();
    this.env = NODE_ENV || 'development';
    this.port = PORT || 3000;

    this.connectToDatabase();
    this.initializeMiddlewares();
    this.initializeRoutes(routes);
    this.initializeErrorHandling();
  }

  public listen() {
    this.app.listen(this.port, () => {
      logger.log(`=================================`);
      logger.log(`======= ENV: ${this.env} =======`);
      logger.log(`🚀 App listening on the port ${this.port}`);
      logger.log(`=================================`);
    });
  }

  public getServer() {
    return this.app;
  }

  private async connectToDatabase() {
    if (this.env !== 'production') {
      set('debug', (collectionName, method, query, doc) => {
        mongooseLogger.log(`${collectionName}.${method} = ${JSON.stringify(query)}`,);
      });
    }

    if (dbConnection) {
      try {
        await connect(dbConnection.url, dbConnection.options);
        // Not awaited: the app serves requests meanwhile, because reads accept both forms.
        migrateStoredCredentials().catch(err => logger.error(`Credential migration stopped: ${err?.message ?? err}`));
      } catch (error) {
        logger.error(error);
      }
    }
  }

  private initializeMiddlewares() {
    this.app.use(cors({ origin: ORIGIN, credentials: CREDENTIALS }));
    this.app.use(express.static(path.join(__dirname, 'public')));
    this.app.use(
      bodyParser.json({
        // Webhooks carry full post content; the 100kb default rejected some of them with 413.
        limit: '5mb',
        verify: (req, res, buf) => {
          if (req.url.includes('/api/webhook')) req['rawBody'] = buf;
        },
      }),
    );
    passportMiddleware.init(this.app);
    this.app.use(hpp());
    this.app.use(helmet());
    this.app.use(compression());
    this.app.use(express.json());
    this.app.use(express.urlencoded({ extended: true }));
    this.app.use(cookieParser());
  }

  private initializeRoutes(routes: Routes[]) {
    routes.forEach(route => {
      this.app.use(route.router);
    });

    this.app.use((req, res, next) => {
      res.sendFile(path.join(__dirname, '/public/index.html'));
    });
  }

  private initializeErrorHandling() {
    this.app.use(errorMiddleware);
  }
}

export default App;
