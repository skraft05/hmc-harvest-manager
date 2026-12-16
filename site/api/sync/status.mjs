import { bindRoute } from '../../server.mjs'

const route = bindRoute('/api/sync/status')

export default route
export { route as GET }
